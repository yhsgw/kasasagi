// macOS の検査のワークフローの形。外部からの PR でも動くので、権限を広げず、秘密の値を記録に残さない。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const text = read(".github/workflows/macos.yml");

interface Job {
  "runs-on": string;
  "timeout-minutes": number;
  permissions?: unknown;
  steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
}
const workflow = parse(text) as { on: unknown; permissions: unknown; jobs: Record<string, Job> };
const { package: making, macos, ...others } = workflow.jobs as { package: Job; macos: Job };
const steps = [...making.steps, ...macos.steps];
const runs = (job: Job) => job.steps.flatMap(({ run }) => run ?? []);
const using = (job: Job, action: string) =>
  job.steps.filter(({ uses }) => uses?.startsWith(`actions/${action}@`)).map((s) => s.with);

test("読み取りの権限だけで動き、シークレットを使わない", () => {
  expect(workflow.on).toEqual({ push: { branches: ["main"] }, pull_request: null });
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(others).toEqual({});
  for (const job of [making, macos]) {
    expect(job.permissions).toBeUndefined();
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(15);
    expect(using(job, "checkout")).toEqual([{ "persist-credentials": false }]);
  }
  expect(text).not.toMatch(/secrets\.|_TOKEN|pull_request_target|continue-on-error/);
  for (const { uses } of steps) if (uses) expect(uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
  for (const run of [...runs(making), ...runs(macos)]) expect(run).not.toContain("${{");
});

test("公開するものと同じ手順で作ったパッケージを、版を固定した環境で確かめる", () => {
  expect(runs(making)).toEqual(["./dev setup dev", "./dev package"]);
  // -latest は、ある日から中身が変わる
  expect([making["runs-on"], macos["runs-on"]]).toEqual(["ubuntu-24.04", "macos-26"]);
  expect(runs(macos)).toEqual([
    "npm ci --ignore-scripts",
    "npx playwright install --only-shell chromium",
    "scripts/test-macos.sh package/*.tgz",
  ]);
  // 開発用のイメージと同じ Node.js。片方だけを上げない
  const [node] = using(macos, "setup-node");
  expect(read("docker/Dockerfile")).toContain(`FROM node:${node?.["node-version"]}-`);
});

test("失敗したときに残すのは、画像だけ", () => {
  expect(using(macos, "upload-artifact").map((w) => w?.path)).toEqual(["/tmp/test-results/**/*.png"]);
});
