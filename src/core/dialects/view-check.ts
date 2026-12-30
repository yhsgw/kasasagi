// ビューの設計の誤りのうち、どの DB でも同じ調べ方のもの。SELECT 文の字句だけで分かることに限る。
import { message } from "../../i18n/message.ts";
import { type Add, type AddWithId, adder, type FoundIssue } from "../issue.ts";
import { compare, type Model, type View } from "../model.ts";
import type { Output, Query, Source } from "../sql/query.ts";
import { orderViews, queryOf, type Target, targetFinder, viewSources } from "../views.ts";
import { dialectOf } from "./index.ts";

export interface ViewContext {
  view: View;
  query: Query;
  /** SELECT 文の中の名前が指すもの */
  find: (path: Source["path"]) => Target;
  add: Add;
}

/** 別名.カラム と書いても、テーブルの定義にはないカラム */
const HIDDEN_COLUMN =
  /^(ctid|tableoid|[cx]m(in|ax)|_?rowid_?|oid|_.*|row_start|row_end|nextval|currval|lastval)$/i;

const label = (path: Source["path"]): string => path.map((n) => n.text).join(".");

/** DB だけの決まりは、own で調べる */
export function checkViews(model: Model, issues: FoundIssue[], own: (context: ViewContext) => void): void {
  if (model.views.length === 0) return;
  const findFor = targetFinder(model);
  const sources = viewSources(model);
  const { cyclic } = orderViews(model, sources);
  const columnsOf = new Map(
    [...model.tables, ...model.views].map((t) => [
      t.name,
      new Set(t.columns.map((c) => c.name.toLowerCase())),
    ]),
  );
  for (const view of [...model.views].sort((a, b) => compare(a.name, b.name))) {
    const found = adder(issues, { table: view.name }, view.name);
    const add: AddWithId = found;
    const query = queryOf(model.database, view.sql);
    const find: ViewContext["find"] = (path) => findFor(path, view.name);
    if (query.problem !== undefined) add("error", query.problem.text, query.problem.id);
    if (cyclic.has(view.name)) {
      const others = (sources.get(view.name) ?? []).filter((n) => cyclic.has(n));
      add("error", message("check.viewCycle", { view: view.name, others }), ["viewCycle", ...others]);
    }
    checkNames(query, find, columnsOf, add);
    checkOutputs(model, view, query, add);
    own({ view, query, find, add: found });
  }
}

function checkNames(
  query: Query,
  find: ViewContext["find"],
  columnsOf: ReadonlyMap<string, ReadonlySet<string>>,
  add: AddWithId,
): void {
  const missing = new Set(query.sources.filter((s) => find(s.path) === "missing").map((s) => label(s.path)));
  for (const name of missing) {
    add("warning", message("check.unknownSource", { name }), ["unknownSource", name]);
  }
  const wrong = new Map<string, string[]>();
  for (const { qualifier, column, sources } of query.references) {
    if (HIDDEN_COLUMN.test(column)) continue;
    const targets = sources.map((s) => find(s.path));
    const names = targets.flatMap((t) => (typeof t === "object" ? [t.name] : []));
    if (names.length < targets.length) continue;
    // カラムを書いていないビューは、何があるか分からない
    const known = names.map((n) => columnsOf.get(n));
    if (known.some((c) => !c || c.size === 0 || c.has(column.toLowerCase()))) continue;
    wrong.set(`${qualifier}.${column}`, [...new Set(names)]);
  }
  for (const [reference, tables] of wrong) {
    add("warning", message("check.unknownColumn", { column: reference, tables }), [
      "unknownColumn",
      ...[reference, ...tables],
    ]);
  }
}

function checkOutputs(model: Model, view: View, { outputs }: Query, add: AddWithId): void {
  const { views } = dialectOf(model);
  const seen = new Set<string>();
  for (const [i, c] of view.columns.entries()) {
    const key = views.names === "fold" ? c.name : c.name.toLowerCase();
    const spot = ["columns", i, "name"];
    if (seen.has(key))
      add("error", message("check.columnCase", { column: c.name }), ["duplicateColumn", c.name], [], spot);
    seen.add(key);
  }
  if (!outputs) return;
  if (outputs.some((o) => o.star)) {
    add("warning", message("check.selectStar"), ["selectStar"]);
    return;
  }
  const [listed, written] = [view.columns.length, outputs.length];
  // BigQuery のマテリアライズドビューでは、カラムの名前は SELECT 文だけで決まる
  if (view.materialized && views.materialized === "bigquery") {
    checkOutputNames(view, outputs, add);
    return;
  }
  if (listed > 0 && listed !== written) {
    const fewer = views.names === "fold" && listed < written;
    add(
      fewer ? "warning" : "error",
      message(fewer ? "check.fewerColumns" : "check.columnCount", { listed, written }),
      [fewer ? "fewerColumns" : "columnCount", listed, written],
    );
  }
  // SQLite は、重複した名前に番号を付ける
  if (listed > 0 || model.database === "sqlite") return;
  const names = new Set<string>();
  for (const { name } of outputs) {
    if (name === undefined) continue;
    if (names.has(name.toLowerCase()))
      add("error", message("check.duplicateOutput", { column: name }), ["duplicateOutput", name]);
    names.add(name.toLowerCase());
  }
}

function checkOutputNames(view: View, outputs: readonly Output[], add: AddWithId): void {
  if (view.columns.length > 0 && view.columns.length !== outputs.length) {
    add(
      "warning",
      message("check.otherColumnCount", { listed: view.columns.length, written: outputs.length }),
      ["otherColumnCount", view.columns.length, outputs.length],
    );
    return;
  }
  view.columns.forEach((c, i) => {
    const name = outputs[i]?.name;
    if (name === undefined || name.toLowerCase() === c.name.toLowerCase()) return;
    const text = message("check.otherColumnName", { column: c.name, name });
    add("warning", text, ["otherColumnName", c.name, name], [], ["columns", i, "name"]);
  });
}

/** 更新できないので、WITH CHECK OPTION を付けると DB が断る形か */
export function isGrouped({ tokens, close }: Query): string | undefined {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.kind === "symbol" && t.text === "(") i = close[i] as number;
    else if (t?.kind === "word" && /^(distinct|group|having|union)$/.test(t.value))
      return t.value.toUpperCase();
  }
  return undefined;
}

export function checkUpdatable({ view, query, add }: ViewContext): void {
  if (!view.checkOption || query.problem !== undefined) return;
  const word = isGrouped(query);
  if (word) add("error", message("check.notUpdatable", { word }), ["notUpdatable", word]);
}
