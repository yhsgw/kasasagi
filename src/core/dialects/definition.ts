// DB から読んだ定義を、モデルに変換する。PostgreSQL 以外の DB で共通に使う。DB への接続は含まない。
import { validateModel } from "../file.ts";
import {
  type Column,
  type Database,
  emptyModel,
  type Model,
  nameProblemOf,
  type ReferentialAction,
  type Relation,
  type Table,
} from "../model.ts";
import { parseComment } from "./comment.ts";
import type { Skipped } from "./dialect.ts";
import { dialectOf } from "./index.ts";
import { atMostOne } from "./keys.ts";
import type { Detail, NoteCode } from "./notes.ts";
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
  const skip = (code: NoteCode, target: string, detail: Detail) =>
    skipped.push({ code, name: target, detail });
  const tables = new Map<string, Table>();

  for (const t of defined) {
    const problem = [t.name, ...t.columns.map((c) => c.name)].map(nameProblemOf).find((p) => p !== undefined);
    const badType = t.columns.find((c) => typeProblem(c.type));
    if (problem || badType) {
      const column = badType?.name ?? "";
      skip("table", t.name, problem ? { code: "badName", problem } : { code: "badType", column });
      continue;
    }
    const { foreignKeys: _, comment, columns, uniques, indexes, ...rest } = t;
    const usable = <T extends { name: string }>(code: NoteCode, items: T[] | undefined): T[] | undefined => {
      const kept = items?.filter((i) => {
        const problem = nameProblemOf(i.name);
        if (problem) skip(code, `${t.name}.${i.name}`, { code: "badName" });
        return !problem;
      });
      return kept?.length ? kept : undefined;
    };
    tables.set(t.name, {
      ...rest,
      ...parseComment(comment || null),
      columns: columns.map(({ comment: text, ...c }) => ({ ...c, ...parseComment(text || null) })),
      uniques: usable("constraint", uniques),
      indexes: usable("index", indexes),
    });
  }

  // 多重度の判定にユニーク制約と索引を使うので、外部キーは最後に変換する
  const relations: Relation[] = [];
  for (const t of defined) {
    const child = tables.get(t.name);
    if (!child) continue;
    for (const f of t.foreignKeys) {
      const label = `${t.name}.${f.name}`;
      if (!tables.has(f.parent)) skip("foreignKey", label, { code: "parentMissing", parent: f.parent });
      else if (f.parentColumns.some((n) => !tables.get(f.parent)?.columns.some((c) => c.name === n)))
        skip("foreignKey", label, { code: "parentColumnMissing", parent: f.parent });
      else if (f.columns.some((n) => !child.columns.some((c) => c.name === n)))
        skip("foreignKey", label, { code: "hiddenColumn" });
      else if (nameProblemOf(f.name)) skip("foreignKey", label, { code: "badName" });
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
