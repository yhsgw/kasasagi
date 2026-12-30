// BigQuery のビューの決まりのうち、公式の文書で確かで、SELECT 文の字句だけで分かるもの。
import { message, type Text } from "../../../i18n/message.ts";
import { placing, within } from "../../issue.ts";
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
  if (view.sql.join("\n").length > MAX_QUERY) add("error", message("check.longQuery"));
  const bare = new Set(query.sources.flatMap((s) => (s.path.length === 1 ? s.path : [])).map((n) => n.text));
  for (const name of bare) {
    add("error", message("check.needsDataset", { name }));
  }
  if (view.materialized) checkMaterialized(model, context);
}

function checkMaterialized(model: Model, { view, query, find, add }: ViewContext): void {
  for (const { path } of query.sources) {
    const name = path.map((n) => n.text).join(".");
    if (path.some((n) => n.text.toUpperCase() === "INFORMATION_SCHEMA"))
      add("error", message("check.informationSchema", { name }));
    if (path.at(-1)?.text.endsWith("*")) add("error", message("check.wildcardTable", { name }));
    const target = find(path);
    const other = typeof target === "object" ? model.views.find((v) => v.name === target.name) : undefined;
    if (other?.materialized) add("error", message("check.readsMaterialized", { view: other.name }));
    else if (other) {
      add("warning", message("check.readsView", { view: other.name }));
    }
  }
  if (query.tokens.some((t, i) => t.text === "@" && query.tokens[i + 1]?.text === "@")) {
    add("error", message("check.systemVariable"));
  }
  checkStorage(model, view, add);
  const minutes = view.stalenessMinutes;
  if (minutes !== undefined && (minutes < STALENESS[0] || minutes > STALENESS[1])) {
    add("error", message("check.staleness"));
  }
  if (view.nonIncremental) {
    if (minutes === undefined) add("error", message("check.needsStaleness"));
  } else checkIncremental(query, find, add);
}

function checkStorage(model: Model, view: View, add: ViewContext["add"]): void {
  const typeOf = (name: string) =>
    baseType(view.columns.find((c) => c.name.toLowerCase() === name.toLowerCase())?.type ?? "");
  if (view.partitionBy !== undefined) {
    const partition = parsePartition(view.partitionBy);
    const { column, types } = partition ?? {};
    if (!partition) add("error", message("check.partitionForm", { expression: view.partitionBy }));
    else if (
      column !== undefined &&
      !view.columns.some((c) => c.name.toLowerCase() === column.toLowerCase())
    ) {
      add("error", message("check.partitionColumn", { column }));
    } else if (column !== undefined) {
      const base = typeOf(column);
      if (base !== undefined && !types?.includes(base))
        add("error", message("check.partitionType", { expression: view.partitionBy, types: types ?? [] }));
    }
    const tables = sourcesOf(model, view).map((n) => model.tables.find((t) => t.name === n));
    if (tables.length > 0 && tables.every((t) => t !== undefined && t.partitionBy === undefined)) {
      add("error", message("check.sourceNotPartitioned"));
    }
  }
  if ((view.clusterBy?.length ?? 0) > MAX_CLUSTER) {
    add("error", message("check.clusterColumns", { max: MAX_CLUSTER }));
  }
  for (const [i, c] of (view.clusterBy ?? []).entries()) {
    const base = typeOf(c);
    if (base !== undefined && !canCluster(base))
      placing(within(add, c))("error", message("check.clusterType", { type: base }), "clusterBy", i);
  }
}

/** 差分だけで更新するマテリアライズドビューの SELECT 文で、使えないもの */
function checkIncremental(
  { tokens, close, sources }: Query,
  find: ViewContext["find"],
  add: ViewContext["add"],
): void {
  const word = (at: number) => (tokens[at]?.kind === "word" ? tokens[at].value : undefined);
  /** 使えないものと、その呼び方。見つけた順に出す */
  const refused = new Map<string, Text>();
  const refuse = (word: string, name: Text = word) => refused.set(word, name);
  const preview = new Set<string>();
  let joined = false;
  tokens.forEach((t, i) => {
    if (t.kind !== "word" || tokens[i - 1]?.text === ".") return;
    const [before, next] = [word(i - 1), word(i + 1)];
    if (t.value === "having" || t.value === "qualify" || t.value === "tablesample") {
      refuse(t.value.toUpperCase());
    } else if (t.value === "over" && (tokens[i + 1]?.text === "(" || next !== undefined)) {
      if (tokens[i - 1]?.text === ")") refuse("over", message("check.windowFunctions"));
    } else if (t.value === "for" && next?.startsWith("system")) refuse("FOR SYSTEM_TIME AS OF");
    else if (t.value === "union" && next === "distinct") refuse("UNION DISTINCT");
    else if (t.value === "union" && next === "all") preview.add("UNION ALL");
    else if (t.value === "intersect" || (t.value === "except" && /^(distinct|all)$/.test(next ?? "")))
      refuse(t.value.toUpperCase());
    else if (t.value === "join") {
      joined = true;
      const kind = before === "outer" ? word(i - 2) : before;
      if (kind === "right" || kind === "full") refuse(`${kind.toUpperCase()} JOIN`);
      if (kind === "left") preview.add("LEFT JOIN");
    } else if (UNSTABLE.test(t.value) && (tokens[i + 1]?.text === "(" || t.value.startsWith("current"))) {
      refuse(`${t.value.toUpperCase()}()`);
    }
  });
  // 集計関数の中の ORDER BY と LIMIT は使えるので、いちばん外だけを見る
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]?.text === "(" && tokens[i]?.kind === "symbol") i = close[i] as number;
    else if (word(i) === "limit" || (word(i) === "order" && word(i + 1) === "by"))
      refuse(word(i) === "limit" ? "LIMIT" : "ORDER BY");
  }
  const names = sources.map((s) => find(s.path)).flatMap((t) => (typeof t === "object" ? [t.name] : []));
  if (joined && new Set(names).size < names.length) refuse("self join", message("check.selfJoin"));
  for (const what of refused.values()) {
    add("error", message("check.notIncremental", { what }));
  }
  for (const what of preview) {
    add("warning", message("check.preview", { what }));
  }
}
