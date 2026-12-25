// モデルの database の値から、使う部品を選ぶ。
import type { Column, Database, Model } from "../model.ts";
import { expressionProblem } from "../sql/query.ts";
import { bigquery } from "./bigquery/index.ts";
import type { DesignIssue, Dialect } from "./dialect.ts";
import { mariadb } from "./mariadb/index.ts";
import { mysql } from "./mysql/index.ts";
import { postgresql } from "./postgresql/index.ts";
import { sqlite } from "./sqlite/index.ts";

const DIALECTS: Record<Database, Dialect> = { postgresql, mysql, mariadb, sqlite, bigquery };

export const dialectOf = (model: { database: Database }): Dialect => DIALECTS[model.database];

/** DDL に書くと、別の文や命令として働くことのあるデフォルトの式と、その理由 */
function unsafeDefaults(model: Model): Map<Column, { table: string; problem: string }> {
  const { syntax } = dialectOf(model).views;
  const found = new Map<Column, { table: string; problem: string }>();
  for (const t of model.tables) {
    for (const c of t.columns) {
      const problem = c.default === undefined ? undefined : expressionProblem(c.default, syntax);
      if (problem !== undefined) found.set(c, { table: t.name, problem });
    }
  }
  return found;
}

/** 安全に書けないデフォルトは、書いていないことをコメントで示す */
export function generateDdl(model: Model): string {
  const { generateDdl } = dialectOf(model);
  const unsafe = unsafeDefaults(model);
  if (unsafe.size === 0) return generateDdl(model);
  const tables = model.tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => (unsafe.has(c) ? { ...c, default: undefined } : c)),
  }));
  const notes = [...unsafe].map(
    ([c, { table, problem }]) =>
      `-- ${table}.${c.name} のデフォルトは書いていません。式を直してください(${problem})\n`,
  );
  return `${notes.join("")}${generateDdl({ ...model, tables })}`;
}

export const checkDesign = (model: Model): DesignIssue[] => [
  ...dialectOf(model).checkDesign(model),
  ...[...unsafeDefaults(model)].map(
    ([c, { table, problem }]): DesignIssue => ({
      severity: "error",
      table,
      message: `${table}: ${c.name}: デフォルトの式を DDL に書けません。${problem}`,
    }),
  ),
];

/** DB の種類を選ぶところに出す名前 */
export function choiceLabel(database: Database): string {
  const { label, experimental } = DIALECTS[database];
  return experimental ? `${label}(試験的)` : label;
}
