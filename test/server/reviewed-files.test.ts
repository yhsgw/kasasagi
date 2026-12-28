// 以前の版で付けた「確認済み」が、そのまま効くことを確かめる。PostgreSQL は test/db/reviewed.test.ts で確かめる。
// test/frozen/reviewed の定義には、図にできないものを、種類と説明ごとにひととおり入れてある。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { run } from "../../src/cli/command.ts";
import { parseModel } from "../../src/core/file.ts";
import { importFiles } from "../../src/server/import/index.ts";
import { expectContents } from "../reviewed-contents.ts";

const at = (path: string) => fileURLToPath(new URL(`../frozen/reviewed/${path}`, import.meta.url));

test.each([
  ["mysql", "definition.json", 35],
  ["mysql-before-views", "definition.json", 3],
  ["mariadb", "definition.json", 45],
  ["bigquery", "definition.json", 22],
  ["sqlite", "definition.sql", 25],
])("%s", async (name, file, count) => {
  const model = at(`${name}/model.kasasagi.json`);
  const definition = at(`${name}/${file}`);
  const mine = parseModel(readFileSync(model, "utf8"));
  const found = await importFiles(mine.database, mine.name, [new File([readFileSync(definition)], file)]);
  expect(await expectContents(mine, found, "file", at(`${name}/contents.jsonl`))).toBe(count);

  // 隣に置いた、以前の版で作った記録を読む
  const written = { out: "", err: "" };
  const code = await run(["compare", model, "--with", definition, "--format", "json"], {
    stdout: (t) => {
      written.out += t;
    },
    stderr: (t) => {
      written.err += t;
    },
  });
  expect(JSON.parse(written.out)).toMatchObject({
    result: "same",
    differences: [],
    notCompared: [],
    reviewed: count,
    unusedReviews: [],
  });
  expect({ code, err: written.err }).toEqual({ code: 0, err: "" });
});

test("反映前の変更を含まないかもしれない SQLite の DB", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reviewed-files-"));
  try {
    const path = join(dir, "x.db");
    const db = new DatabaseSync(path);
    db.exec(
      "pragma journal_mode = wal; create table one (id integer primary key); pragma wal_checkpoint(truncate)",
    );
    const found = await importFiles("sqlite", "x", [new File([readFileSync(path)], "x.db")]);
    db.close();
    expect(await expectContents(found.model, found, "file", at("sqlite/wal.jsonl"))).toBe(1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
