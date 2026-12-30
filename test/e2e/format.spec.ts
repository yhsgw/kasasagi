// format で整えた結果が、本物の画面で開いて保存したものと同じになること。モデルごとの細かい確認は test/server/format.test.ts。
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { CLI } from "../program.ts";
import { expect, test } from "./fixture.ts";

const format = (path: string, ...more: string[]) => {
  const [command, ...first] = CLI;
  const args = [...first, "format", path, "--format", "json", ...more];
  const { status, stdout } = spawnSync(command, args, { encoding: "utf8" });
  return { status, result: JSON.parse(stdout).result };
};

for (const file of [
  "examples/library-views.kasasagi.json",
  "test/frozen/mysql/views.kasasagi.json",
  "test/frozen/mariadb/views.kasasagi.json",
  "test/frozen/sqlite/views.kasasagi.json",
  "test/frozen/bigquery/views.kasasagi.json",
])
  test(`${file}: 画面で保存したファイルは、format で整えたものと 1 バイトも違わない`, async ({
    workspace,
  }) => {
    const model = parseModel(await readFile(file, "utf8"));
    const names = [...model.tables, ...model.views].map((t) => t.name);
    const layout = Object.fromEntries(
      names.map((n, i) => [n, { x: (i % 4) * 420, y: Math.floor(i / 4) * 460 }]),
    );
    const [moved = ""] = names;
    const messy = (m: Model) =>
      `\ufeff${JSON.stringify({ ...m, tables: [...m.tables].reverse(), relations: [...m.relations].reverse() }, null, 3)}`;
    await workspace.open(messy({ ...model, layout }));
    await expect(workspace.table(moved)).toBeVisible();
    // 何かを変えないと、保存できない
    await workspace.drag(moved, 40, 40);
    await workspace.save();
    const saved = await workspace.read();
    // 同じ場所に置いた、整っていないファイルを整える
    const place = parseModel(saved).layout[moved];
    expect(place).not.toEqual(layout[moved]);
    expect(saved).not.toBe(serializeModel({ ...model, layout }));
    expect(format(workspace.path, "--check")).toEqual({ status: 0, result: "unchanged" });
    workspace.close();
    await writeFile(
      workspace.path,
      messy({ ...model, layout: { ...layout, [moved]: place as { x: number; y: number } } }),
    );
    expect(format(workspace.path)).toEqual({ status: 0, result: "changed" });
    expect(await workspace.read()).toBe(saved);
  });
