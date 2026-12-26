// alter のうち、DB につながる前に分かること。本物の DB に流す確認は test/db/alter.test.ts で行う。
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "../../src/cli/command.ts";
import { serializeModel } from "../../src/core/file.ts";
import { DATABASES, emptyModel, type Model } from "../../src/core/model.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "alter-"));
});
afterEach(() => rm(dir, { recursive: true }));

function save(model: Model): string {
  const path = join(dir, "x.kasasagi.json");
  writeFileSync(path, serializeModel(model));
  return path;
}
async function alter(...args: string[]) {
  let [out, err] = ["", ""];
  const code = await run(["alter", ...args], {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

test.each(DATABASES.filter((d) => d !== "postgresql"))(
  "%s のモデルは、理由を書いて 2 で終わる",
  async (database) => {
    const output = join(dir, "out.sql");
    const found = await alter(save(emptyModel("x", database)), "--db", "--output", output);
    expect(found).toMatchObject({ code: 2, out: "" });
    expect(found.err).toContain("PostgreSQL のモデルだけ");
    expect(found.err).toContain("compare");
    expect(existsSync(output)).toBe(false);
  },
);

test("設計にエラーがあれば、DB につながずに 1 で終わる", async () => {
  const broken: Model = {
    ...emptyModel("x"),
    tables: [{ name: "a", columns: [{ name: "id", type: "text", identity: "always" }] }],
  };
  const found = await alter(save(broken), "--db");
  expect(found).toMatchObject({ code: 1, out: "" });
  expect(found.err).toContain("SQL を出しません");
});

test("使えない指定は 2 で終わり、値を出さない", async () => {
  const path = save(emptyModel("x"));
  expect((await alter(path)).err).toContain("--db を指定してください");
  for (const args of [
    ["--include", "himitsu"],
    ["--with", "himitsu"],
    ["--format", "json"],
    ["--rename", "himitsu=b"],
  ]) {
    const found = await alter(path, "--db", ...args);
    expect(found).toMatchObject({ code: 2, out: "" });
    expect(found.err).not.toContain("himitsu");
  }
});
