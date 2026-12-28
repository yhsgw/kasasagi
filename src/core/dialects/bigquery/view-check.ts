// BigQuery のビューの決まりのうち、公式の文書で確かで、SELECT 文の字句だけで分かるもの。
import { within } from "../../issue.ts";
import type { Model, View } from "../../model.ts";
import type { Query } from "../../sql/query.ts";
import { sourcesOf } from "../../views.ts";
import type { ViewContext } from "../view-check.ts";
import { MAX_CLUSTER } from "./limits.ts";
import { parsePartition } from "./partition.ts";
import { baseType, canCluster } from "./types.ts";

const MAX_QUERY = 256 * 1024;
/** max_staleness の範囲(分)。30 分から 3 日まで */
const STALENESS = [30, 3 * 24 * 60] as const;
/** 差分だけで更新できない関数のうち、文書に名前があるもの */
const UNSTABLE = /^(rand|current_date|current_time|session_user)$/;

export function checkBigQueryView(model: Model, context: ViewContext): void {
  const { view, query, add } = context;
  if (view.sql.join("\n").length > MAX_QUERY) add("error", "SELECT 文が 256K 文字を超えています");
  const bare = new Set(query.sources.filter((s) => s.path.length === 1).map((s) => s.path[0]?.text));
  for (const name of bare) {
    add("error", `SELECT 文の ${name} に、データセットを付けてください。BigQuery のビューの中では省けません`);
  }
  if (view.materialized) checkMaterialized(model, context);
}

function checkMaterialized(model: Model, { view, query, find, add }: ViewContext): void {
  for (const { path } of query.sources) {
    const name = path.map((n) => n.text).join(".");
    if (path.some((n) => n.text.toUpperCase() === "INFORMATION_SCHEMA"))
      add("error", `INFORMATION_SCHEMA は、マテリアライズドビューでは読めません(${name})`);
    if (path.at(-1)?.text.endsWith("*"))
      add("error", `ワイルドカードのテーブルは、マテリアライズドビューでは読めません(${name})`);
    const target = find(path);
    const other = typeof target === "object" ? model.views.find((v) => v.name === target.name) : undefined;
    if (other?.materialized)
      add("error", `マテリアライズドビューは、ほかのマテリアライズドビュー ${other.name} を読めません`);
    else if (other) {
      add(
        "warning",
        `普通のビュー ${other.name} を読むマテリアライズドビューは、BigQuery のプレビューの機能です`,
      );
    }
  }
  if (query.tokens.some((t, i) => t.text === "@" && query.tokens[i + 1]?.text === "@")) {
    add("error", "@@ で始まる変数は、マテリアライズドビューでは使えません");
  }
  checkStorage(model, view, add);
  const minutes = view.stalenessMinutes;
  if (minutes !== undefined && (minutes < STALENESS[0] || minutes > STALENESS[1])) {
    add("error", "許す古さは、30 分から 3 日までの間で決めてください");
  }
  if (view.nonIncremental) {
    if (minutes === undefined)
      add("error", "差分で更新できない SELECT 文を許すときは、許す古さも決めてください");
  } else checkIncremental(query, find, add);
}

function checkStorage(model: Model, view: View, add: ViewContext["add"]): void {
  const typeOf = (name: string) =>
    baseType(view.columns.find((c) => c.name.toLowerCase() === name.toLowerCase())?.type ?? "");
  if (view.partitionBy !== undefined) {
    const partition = parsePartition(view.partitionBy);
    const { column, types } = partition ?? {};
    if (!partition)
      add("error", `パーティションの式 ${view.partitionBy} は、BigQuery で使える形ではありません`);
    else if (
      column !== undefined &&
      !view.columns.some((c) => c.name.toLowerCase() === column.toLowerCase())
    ) {
      add("error", `パーティションの式にあるカラム ${column} がありません`);
    } else if (column !== undefined) {
      const base = typeOf(column);
      if (base !== undefined && !types?.includes(base))
        add(
          "error",
          `パーティションの式 ${view.partitionBy} に使えるのは、${types?.join("、")} のカラムだけです`,
        );
    }
    const tables = sourcesOf(model, view).map((n) => model.tables.find((t) => t.name === n));
    if (tables.length > 0 && tables.every((t) => t !== undefined && t.partitionBy === undefined)) {
      add(
        "error",
        "元のテーブルがパーティションに分かれていないので、マテリアライズドビューも分けられません",
      );
    }
  }
  if ((view.clusterBy?.length ?? 0) > MAX_CLUSTER) {
    add("error", `クラスタリングのカラムが ${MAX_CLUSTER} 個を超えています`);
  }
  for (const c of view.clusterBy ?? []) {
    const base = typeOf(c);
    if (base !== undefined && !canCluster(base))
      within(add, c)("error", `型 ${base} は、クラスタリングに使えません`);
  }
}

/** 差分だけで更新するマテリアライズドビューの SELECT 文で、使えないもの */
function checkIncremental(
  { tokens, close, sources }: Query,
  find: ViewContext["find"],
  add: ViewContext["add"],
): void {
  const word = (at: number) => (tokens[at]?.kind === "word" ? tokens[at].value : undefined);
  const refused = new Set<string>();
  const preview = new Set<string>();
  let joined = false;
  tokens.forEach((t, i) => {
    if (t.kind !== "word" || tokens[i - 1]?.text === ".") return;
    const [before, next] = [word(i - 1), word(i + 1)];
    if (t.value === "having" || t.value === "qualify" || t.value === "tablesample") {
      refused.add(t.value.toUpperCase());
    } else if (t.value === "over" && (tokens[i + 1]?.text === "(" || next !== undefined)) {
      if (tokens[i - 1]?.text === ")") refused.add("ウィンドウ関数");
    } else if (t.value === "for" && next?.startsWith("system")) refused.add("FOR SYSTEM_TIME AS OF");
    else if (t.value === "union" && next === "distinct") refused.add("UNION DISTINCT");
    else if (t.value === "union" && next === "all") preview.add("UNION ALL");
    else if (t.value === "intersect" || (t.value === "except" && /^(distinct|all)$/.test(next ?? "")))
      refused.add(t.value.toUpperCase());
    else if (t.value === "join") {
      joined = true;
      const kind = before === "outer" ? word(i - 2) : before;
      if (kind === "right" || kind === "full") refused.add(`${kind.toUpperCase()} JOIN`);
      if (kind === "left") preview.add("LEFT JOIN");
    } else if (UNSTABLE.test(t.value) && (tokens[i + 1]?.text === "(" || t.value.startsWith("current"))) {
      refused.add(`${t.value.toUpperCase()}()`);
    }
  });
  // 集計関数の中の ORDER BY と LIMIT は使えるので、いちばん外だけを見る
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]?.text === "(" && tokens[i]?.kind === "symbol") i = close[i] as number;
    else if (word(i) === "limit" || (word(i) === "order" && word(i + 1) === "by"))
      refused.add(word(i) === "limit" ? "LIMIT" : "ORDER BY");
  }
  const names = sources.map((s) => find(s.path)).flatMap((t) => (typeof t === "object" ? [t.name] : []));
  if (joined && new Set(names).size < names.length) refused.add("同じテーブルどうしの JOIN");
  for (const what of refused) {
    add(
      "error",
      `${what} は、差分で更新するマテリアライズドビューでは使えません。使うときは、差分で更新できない SELECT 文を許してください`,
    );
  }
  for (const what of preview) {
    add("warning", `マテリアライズドビューの ${what} は、BigQuery のプレビューの機能です`);
  }
}
