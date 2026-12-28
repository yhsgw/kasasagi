// 確認済みの記録に入る指紋のもとを、1 件 1 行にする。test/frozen/reviewed のファイルと比べる。
import { expect } from "vitest";
import {
  compareWith,
  contentOf,
  itemsIn,
  NO_RENAMES,
  type Other,
  type Target,
} from "../src/core/compare/evaluate.ts";
import type { Model } from "../src/core/model.ts";
import type { Imported } from "../src/server/import/index.ts";

/** ファイルの中身は、以前の版で作ったもの。ここが変わると、利用者が付けた「確認済み」が効かなくなる */
export async function expectContents(
  mine: Model,
  found: Imported,
  kind: Target["kind"],
  path: string,
): Promise<number> {
  const other: Other = { ...found, theirs: { kind, database: mine.database } };
  const items = itemsIn(compareWith(mine, other, NO_RENAMES));
  const lines = items.map((i) => JSON.stringify([i.id, contentOf(i)])).sort();
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(path);
  return items.length;
}
