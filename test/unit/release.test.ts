// 公開のワークフローの、安全のための形。npm への証明を使えるジョブで、リポジトリや依存のコードを動かさない。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const text = read(".github/workflows/release.yml");

interface Job {
  if?: string;
  permissions: Record<string, string>;
  environment?: string;
  container?: string;
  steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
}
const release = parse(text) as {
  on: unknown;
  permissions: unknown;
  concurrency: unknown;
  jobs: Record<string, Job>;
};
const { build, stage, ...others } = release.jobs as { build: Job; stage: Job };
const steps = [...build.steps, ...stage.steps];

test("v* のタグでだけ動き、1 つずつ動く", () => {
  expect(release.on).toEqual({ push: { tags: ["v*"] } });
  expect(release.concurrency).toEqual({ group: "release", "cancel-in-progress": false });
  expect(others).toEqual({});
  // fork では、作るジョブが動かないので、仮置きも動かない
  expect(build.if).toMatch(/^\$\{\{ !github\.event\.repository\.fork \}\}$/);
});

test("作るジョブは、読み取りの権限だけを持ち、判定と検査を通してから作る", () => {
  expect(release.permissions).toEqual({});
  expect(build.permissions).toEqual({ contents: "read" });
  expect(build.environment).toBeUndefined();
  expect(build.steps.flatMap(({ run }) => run ?? [])).toEqual([
    'scripts/check-release.sh "$GITHUB_REF_NAME"',
    "./dev setup",
    "./dev check",
    "./dev package",
  ]);
  const uploads = build.steps.filter(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
  expect(uploads.map((s) => [s.with?.path, s.with?.["retention-days"]])).toEqual([["out/*.tgz", 1]]);
});

test("仮置きするジョブは、受け取ったファイルを仮置きするだけで、ほかのコードを取り込まない", () => {
  expect(stage.permissions).toEqual({ "id-token": "write" });
  expect(stage.environment).toBe("npm");
  expect(stage.steps).toHaveLength(2);
  expect(stage.steps[0]?.uses).toMatch(/^actions\/download-artifact@/);
  expect(stage.steps[1]?.run?.trim().split("\n")).toEqual([
    "set -- package/*.tgz",
    "[ $# = 1 ]",
    'npm stage publish "./$1" --provenance --access public',
  ]);
  // 開発用のイメージと同じもの。片方だけを上げない
  expect(read("docker/Dockerfile")).toContain(`FROM ${stage.container} AS base\n`);
});

test("アクションはハッシュで固定し、長く使える鍵と、外から来る文字のシェルへの埋め込みがない", () => {
  for (const { uses } of steps) if (uses) expect(uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
  for (const { run } of steps) expect(run ?? "").not.toMatch(/\$\{\{/);
  expect(text).not.toMatch(
    /secrets|_TOKEN|NPM_CONFIG|npmrc|pull_request|workflow_dispatch|continue-on-error/i,
  );
});
