// ビューと、その元になるテーブルやビューとの関係。SELECT 文から毎回求め、ファイルには書かない。
import { dialectOf } from "./dialects/index.ts";
import { compare, type Database, type Model, type View } from "./model.ts";
import { type Name, type Query, readQuery } from "./sql/query.ts";

/** 編集で変わらない SELECT 文は同じ配列のまま残るので、読み取った結果を使い回す */
const cache = new Map<Database, WeakMap<readonly string[], Query>>();

export function queryOf(database: Database, sql: readonly string[]): Query {
  let known = cache.get(database);
  if (!known) {
    known = new WeakMap();
    cache.set(database, known);
  }
  let query = known.get(sql);
  if (!query) {
    query = readQuery(sql.join("\n"), dialectOf({ database }).views.syntax);
    known.set(sql, query);
  }
  return query;
}

/** 名前が指すもの。external は、モデルの外のスキーマのもの */
export type Target = { name: string } | "missing" | "external";

/** SELECT 文の中の名前が指すものを探す。reader は、その SELECT 文を持つビューの名前 */
export type Find = (path: readonly Name[], reader: string) => Target;

/** SELECT 文の中の名前から、モデルのテーブルかビューを探す関数を作る */
export function targetFinder(model: Model): Find {
  const { names } = dialectOf(model).views;
  const all = [...model.tables, ...model.views].map((t) => t.name);
  const exact = new Set(all);
  const loose = new Map(all.map((n) => [n.toLowerCase(), n]));
  const same = (a: string, b: string) => (names === "exact" ? a === b : a.toLowerCase() === b.toLowerCase());
  return (path, reader) => {
    const last = path.at(-1);
    if (!last) return "missing";
    const qualifier = path.at(-2)?.text;
    if (qualifier !== undefined) {
      const own = model.database === "sqlite" ? "main" : model.schema;
      if (own !== undefined && !same(qualifier, own)) return "external";
    }
    const text = names === "fold" && !last.quoted ? last.text.toLowerCase() : last.text;
    const found = exact.has(text)
      ? text
      : names === "insensitive"
        ? loose.get(text.toLowerCase())
        : undefined;
    // スキーマを決めていないモデルでは、別のスキーマのものかもしれない。自分と同じ名前なら、必ずそうなる
    const unknown = qualifier !== undefined && model.schema === undefined && model.database !== "sqlite";
    if (found !== undefined && !(unknown && found === reader)) return { name: found };
    return unknown || SYSTEM_NAMES[model.database].test(last.text) ? "external" : "missing";
  };
}

/** DB にはじめからある名前 */
const SYSTEM_NAMES: Record<Database, RegExp> = {
  postgresql: /^pg_/i,
  mysql: /^dual$/i,
  mariadb: /^dual$/i,
  sqlite: /^sqlite_/i,
  bigquery: /^INFORMATION_SCHEMA$/i,
};

/** ビューが直接読む、モデルのテーブルとビューの名前。SELECT 文に出てくる順 */
export function sourcesOf(model: Model, view: View, find = targetFinder(model)): string[] {
  const found = new Set<string>();
  for (const { path } of queryOf(model.database, view.sql).sources) {
    const target = find(path, view.name);
    if (typeof target === "object") found.add(target.name);
  }
  return [...found];
}

/** すべてのビューの、元になるもの */
export function viewSources(model: Model): Map<string, string[]> {
  if (model.views.length === 0) return new Map();
  const find = targetFinder(model);
  return new Map(model.views.map((v) => [v.name, sourcesOf(model, v, find)]));
}

export interface ViewLink {
  source: string;
  view: string;
}

/** 図に引く、元になるものからビューへの線。同じ組は 1 本だけ */
export const viewLinks = (model: Model): ViewLink[] =>
  [...viewSources(model)].flatMap(([view, from]) => from.map((source) => ({ source, view })));

export interface ViewOrder {
  /** 元になるものが先に来る順。同じ段の中は名前の順 */
  ordered: View[];
  /** 循環しているビューと、循環しているビューの間にあるもの */
  cyclic: Set<string>;
}

export function orderViews(model: Model, sources = viewSources(model)): ViewOrder {
  const rest = new Map(model.views.map((v) => [v.name, v]));
  const byName = (views: Iterable<View>) => [...views].sort((a, b) => compare(a.name, b.name));
  const ordered: View[] = [];
  for (;;) {
    const ready = [...rest.values()].filter((v) => !sources.get(v.name)?.some((s) => rest.has(s)));
    if (ready.length === 0) break;
    ordered.push(...byName(ready));
    for (const v of ready) rest.delete(v.name);
  }
  // 残ったものから、循環を読むだけのビューを除く
  const left = byName(rest.values());
  const cyclic = new Set(rest.keys());
  for (;;) {
    const read = new Set([...cyclic].flatMap((n) => sources.get(n) ?? []));
    const outside = [...cyclic].filter((n) => !read.has(n));
    if (outside.length === 0) break;
    for (const n of outside) cyclic.delete(n);
  }
  return { ordered: [...ordered, ...left], cyclic };
}

/** ビューの SELECT 文が、source のカラムを使っているか。別のテーブルのカラムだと分かるものは除く */
export function namesColumn(model: Model, view: View, source: string, column: string, find: Find): boolean {
  const wanted = column.toLowerCase();
  const { words, tokens, references } = queryOf(model.database, view.sql);
  if (!words.has(wanted)) return false;
  const written = tokens.filter(
    (t) => (t.kind === "word" || t.kind === "name") && t.value.toLowerCase() === wanted,
  ).length;
  const elsewhere = references.filter((r) => {
    if (r.column.toLowerCase() !== wanted) return false;
    const targets = r.sources.map((s) => find(s.path, view.name));
    return !targets.some((t) => typeof t === "object" && t.name === source);
  }).length;
  return written > elsewhere;
}

/**
 * SELECT 文に name と書いているビューを、among の中から探す。column を渡すと、name を使い、column とも
 * 書いているものを探す。
 */
export function viewsNaming(model: Model, name: string, among: readonly string[], column?: string): string[] {
  const find = targetFinder(model);
  return model.views
    .filter((v) => among.includes(v.name) && sourcesOf(model, v, find).includes(name))
    .filter((v) => column === undefined || namesColumn(model, v, name, column, find))
    .map((v) => v.name);
}

export interface ViewUser {
  name: string;
  /** SELECT 文に直接書いているか。偽なら、別のビューを通して使っている */
  direct: boolean;
}

/** テーブルかビューを使っているビュー。直接のものが先 */
export function usersOf(model: Model, name: string, sources = viewSources(model)): ViewUser[] {
  const users = new Map<string, string[]>();
  for (const [view, from] of sources) for (const s of from) users.set(s, [...(users.get(s) ?? []), view]);
  const direct = new Set(users.get(name));
  const seen = new Set(direct);
  for (const n of seen) for (const next of users.get(n) ?? []) if (next !== name) seen.add(next);
  return [...seen]
    .map((n) => ({ name: n, direct: direct.has(n) }))
    .sort((a, b) => Number(b.direct) - Number(a.direct) || compare(a.name, b.name));
}
