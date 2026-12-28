// モデルの database の値から、使う部品を選ぶ。
import type { Language } from "../../i18n/languages.ts";
import { message, type Text, translator } from "../../i18n/message.ts";
import { adder, type DesignIssue, type FoundIssue, type Problem, writeIssue } from "../issue.ts";
import type { Column, Database, Model } from "../model.ts";
import { expressionProblem } from "../sql/query.ts";
import { bigquery } from "./bigquery/index.ts";
import type { Dialect } from "./dialect.ts";
import { mariadb } from "./mariadb/index.ts";
import { mysql } from "./mysql/index.ts";
import { postgresql } from "./postgresql/index.ts";
import { sqlite } from "./sqlite/index.ts";

const DIALECTS: Record<Database, Dialect> = { postgresql, mysql, mariadb, sqlite, bigquery };

export const dialectOf = (model: { database: Database }): Dialect => DIALECTS[model.database];

/** DDL に書くと、別の文や命令として働くことのあるデフォルトの式と、その理由 */
function unsafeDefaults(model: Model): Map<Column, { table: string; problem: Problem }> {
  const { syntax } = dialectOf(model).views;
  const found = new Map<Column, { table: string; problem: Problem }>();
  for (const t of model.tables) {
    for (const c of t.columns) {
      const problem = c.default === undefined ? undefined : expressionProblem(c.default, syntax);
      if (problem !== undefined) found.set(c, { table: t.name, problem });
    }
  }
  return found;
}

/**
 * 安全に書けないデフォルトは、書いていないことをコメントで示す。
 * DDL のコメントは、いつも英語で書く。作る人の言語で、git に入れた SQL に差分が出ないようにする
 */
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
      `-- The default of ${table}.${c.name} is not included. Fix the expression (${translator("en").say(problem.text)})\n`,
  );
  return `${notes.join("")}${generateDdl({ ...model, tables })}`;
}

/** 設計の誤りの、場所と本文と符号 */
export function findIssues(model: Model): FoundIssue[] {
  const issues = dialectOf(model).findIssues(model);
  for (const [c, { table, problem }] of unsafeDefaults(model)) {
    const text = message("check.unsafeDefault", { reason: problem.text });
    adder(issues, { table }, table)("error", text, ["unsafeDefault", ...problem.id], [c.name]);
  }
  return issues;
}

/** コマンドの結果に出す形 */
export const checkDesign = (model: Model, language: Language): DesignIssue[] =>
  findIssues(model).map((issue) => writeIssue(issue, language));

/** DB の種類を選ぶところに出す名前 */
export function choiceLabel(database: Database): Text {
  const { label, experimental } = DIALECTS[database];
  return experimental ? message("common.experimental", { name: label }) : label;
}
