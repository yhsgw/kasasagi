// DB から読んだ定義を、モデルに変換する。PostgreSQL 以外の DB で共通に使う。DB への接続は含まない。
import { validateModel } from "../file.ts";
import {
  type Column,
  type Database,
  emptyModel,
  type Model,
  nameProblem,
  type ReferentialAction,
  type Relation,
  type Table,
} from "../model.ts";
import { parseComment } from "./comment.ts";
import type { Skipped } from "./dialect.ts";
import { dialectOf } from "./index.ts";
import { atMostOne } from "./keys.ts";
import type { NoteKind } from "./notes.ts";
import { type DefinedView, viewsFrom } from "./view-definition.ts";

export interface DefinedColumn extends Pick<Column, "name" | "type" | "notNull" | "default" | "identity"> {
  type: string;
  comment: string | null;
}

export interface DefinedForeignKey {
  name: string;
  columns: string[];
  parent: string;
  parentColumns: string[];
  onDelete?: ReferentialAction | undefined;
  onUpdate?: ReferentialAction | undefined;
}

export interface DefinedTable extends Omit<Table, "columns" | "logicalName" | "comment"> {
  comment: string | null;
  columns: DefinedColumn[];
  foreignKeys: DefinedForeignKey[];
}

/** 読み取った定義をモデルにする。扱えないものは、skipped に足して除く */
export function modelFromTables(
  database: Database,
  name: string,
  defined: readonly DefinedTable[],
  skipped: Skipped[],
  views: readonly DefinedView[] = [],
): Model {
  const { typeProblem } = dialectOf({ database });
  const skip = (kind: NoteKind, target: string, detail: string) =>
    skipped.push({ kind, name: target, detail });
  const tables = new Map<string, Table>();

  for (const t of defined) {
    const problem = [t.name, ...t.columns.map((c) => c.name)].map(nameProblem).find((p) => p !== undefined);
    const badType = t.columns.find((c) => typeProblem(c.type));
    if (problem || badType) {
      const reason = problem ? `名前を扱えません(${problem})` : `カラム ${badType?.name} の型を扱えません`;
      skip("テーブル", t.name, reason);
      continue;
    }
    const { foreignKeys: _, comment, columns, uniques, indexes, ...rest } = t;
    const usable = <T extends { name: string }>(kind: NoteKind, items: T[] | undefined): T[] | undefined => {
      const kept = items?.filter((i) => {
        if (nameProblem(i.name)) skip(kind, `${t.name}.${i.name}`, "名前を扱えません");
        return !nameProblem(i.name);
      });
      return kept?.length ? kept : undefined;
    };
    tables.set(t.name, {
      ...rest,
      ...parseComment(comment || null),
      columns: columns.map(({ comment: text, ...c }) => ({ ...c, ...parseComment(text || null) })),
      uniques: usable("制約", uniques),
      indexes: usable("インデックス", indexes),
    });
  }

  // 多重度の判定にユニーク制約と索引を使うので、外部キーは最後に変換する
  const relations: Relation[] = [];
  for (const t of defined) {
    const child = tables.get(t.name);
    if (!child) continue;
    for (const f of t.foreignKeys) {
      const label = `${t.name}.${f.name}`;
      if (!tables.has(f.parent))
        skip("外部キー", label, `参照先の ${f.parent} が、取り込みの対象にありません`);
      else if (f.parentColumns.some((n) => !tables.get(f.parent)?.columns.some((c) => c.name === n)))
        skip("外部キー", label, `参照先のカラムが ${f.parent} にありません`);
      else if (f.columns.some((n) => !child.columns.some((c) => c.name === n)))
        skip("外部キー", label, "権限がなく、見えないカラムがあります");
      else if (nameProblem(f.name)) skip("外部キー", label, "名前を扱えません");
      else {
        relations.push({
          name: f.name,
          parent: { table: f.parent, columns: f.parentColumns },
          child: { table: t.name, columns: f.columns },
          childCardinality: atMostOne(child, f.columns) ? "0..1" : "0..n",
          ...(f.onDelete && f.onDelete !== "noAction" ? { onDelete: f.onDelete } : {}),
          ...(f.onUpdate && f.onUpdate !== "noAction" ? { onUpdate: f.onUpdate } : {}),
        });
      }
    }
  }
  return validateModel({
    ...emptyModel(name, database),
    tables: [...tables.values()],
    views: viewsFrom(database, views, skip),
    relations,
  });
}
