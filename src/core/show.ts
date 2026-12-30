// モデルの一部だけを読む。結果の値と、それを文字にする部分を分け、ファイルの読み込みはしない。
import { type Message, message, type Text, type Translator } from "../i18n/message.ts";
import { similarity } from "./compare/renames.ts";
import { safeLine } from "./compare/safe-text.ts";
import { dialectOf } from "./dialects/index.ts";
import { type Database, itemsOf, type Model, type Relation } from "./model.ts";
import { inFileOrder, writeDomain, writeRelation, writeTable, writeView } from "./serialize.ts";
import { queryOf, targetFinder, viewLinks } from "./views.ts";

const WRITERS = { domains: writeDomain, tables: writeTable, views: writeView, relations: writeRelation };
type Part = keyof typeof WRITERS;
const PARTS = Object.keys(WRITERS) as Part[];
/** 出していないものの数 */
type Omitted = Record<Part | "layout", number>;

interface Head {
  database: Database;
  schema?: string;
}
interface Listed {
  name: string;
  logicalName?: string;
  columns: number;
}
/** テーブルとビューの一覧 */
export interface Listing extends Head {
  tables: Listed[];
  views: Listed[];
  omitted: Omitted;
}
/** 選んだものと、そこからつながるもの。中身は、ファイルに書く値のまま */
export interface Excerpt extends Head, Record<Part, unknown[]> {
  requested: string[];
  around: number;
  /** ファイルが整っていて、書き出した行がファイルの行と同じか */
  formatted: boolean;
  /** 出したものと、出していないものとのつながり */
  outside: {
    relations: { name: string; child: string; parent: string }[];
    views: { view: string; source: string }[];
  };
  /** SELECT 文を読み取れないので、何を読むか分からないビュー */
  untracedViews: string[];
  omitted: Omitted;
}

const headOf = ({ database, schema }: Model): Head => ({
  database,
  ...(schema === undefined ? {} : { schema }),
});

export function listModel(model: Model): Listing {
  const { tables, views } = inFileOrder(model);
  const row = ({ name, logicalName, columns }: (typeof tables | typeof views)[number]): Listed => ({
    name,
    ...(logicalName === undefined ? {} : { logicalName }),
    columns: columns.length,
  });
  return {
    ...headOf(model),
    tables: tables.map(row),
    views: views.map(row),
    omitted: {
      domains: model.domains.length,
      tables: 0,
      views: 0,
      relations: model.relations.length,
      layout: Object.keys(model.layout).length,
    },
  };
}

/** 1 つの名前につき出す、近い名前の数 */
const MAX_NEAR = 5;

/** 渡された名前が指すもの。大文字と小文字の扱いは、SELECT 文の中の、引用符で囲んだ名前と同じ */
export function findNames(
  model: Model,
  given: readonly string[],
): { found: string[]; missing: { name: string; near: string[] }[] } {
  const find = targetFinder(model);
  const found = new Set<string>();
  const missing: { name: string; near: string[] }[] = [];
  for (const name of new Set(given)) {
    const target = find([{ text: name, quoted: true }], "");
    if (typeof target === "object") found.add(target.name);
    else missing.push({ name, near: nearNames(model, name) });
  }
  return { found: [...found], missing };
}

function nearNames(model: Model, name: string): string[] {
  const wanted = name.toLowerCase();
  const near = (other: string) =>
    Math.max(
      similarity(name, other),
      [...wanted].length >= 3 && other.toLowerCase().includes(wanted) ? 0.5 : 0,
    );
  return itemsOf(model)
    .map((t) => ({
      name: t.name,
      score: Math.max(near(t.name), t.logicalName === undefined ? 0 : near(t.logicalName)),
    }))
    .filter(({ score }) => score >= 0.4)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_NEAR)
    .map((t) => t.name);
}

/** 外部キーとビューの参照を、両方の向きに around 段までたどる */
function reach(names: readonly string[], links: readonly (readonly [string, string])[], around: number) {
  const next = new Map<string, string[]>();
  const join = (from: string, to: string) => {
    const known = next.get(from);
    if (known) known.push(to);
    else next.set(from, [to]);
  };
  for (const [a, b] of links) {
    join(a, b);
    join(b, a);
  }
  const reached = new Set(names);
  let edge = [...reached];
  for (let i = 0; i < around && edge.length > 0; i++) {
    edge = [...new Set(edge.flatMap((name) => next.get(name) ?? []))].filter((name) => !reached.has(name));
    for (const name of edge) reached.add(name);
  }
  return reached;
}

/** formatted は、ファイルが整っているか。lines は、整ったファイルの行 */
export function excerptOf(
  model: Model,
  formatted: boolean,
  requested: string[],
  around: number,
): { value: Excerpt; lines: Record<Part, string[]> } {
  const sources = viewLinks(model);
  const links = [
    ...model.relations.map((r) => [r.child.table, r.parent.table] as const),
    ...sources.map((l) => [l.view, l.source] as const),
  ];
  const range = reach(requested, links, around);
  const isIn = ({ name }: { name: string }) => range.has(name);
  const used = new Set(model.tables.filter(isIn).flatMap((t) => t.columns.map((c) => c.domain)));
  const ends = (r: Relation) => [r.child.table, r.parent.table].filter((name) => range.has(name)).length;
  const crosses = (a: string, b: string) => range.has(a) !== range.has(b);

  const all = inFileOrder(model);
  const pick = <T>(part: Part, items: readonly T[], isShown: (item: T) => boolean) => {
    const write = WRITERS[part] as (item: T) => string;
    // 続くものがあれば , が付くところまで、ファイルと同じにする
    const shown = items.flatMap((item, i) =>
      isShown(item) ? [{ text: write(item), comma: i < items.length - 1 ? "," : "" }] : [],
    );
    return {
      values: shown.map((w) => JSON.parse(w.text) as unknown),
      lines: shown.flatMap((w) => `    ${w.text}${w.comma}`.split("\n")),
      omitted: items.length - shown.length,
    };
  };
  const parts = {
    domains: pick("domains", all.domains, (d) => used.has(d.name)),
    tables: pick("tables", all.tables, isIn),
    views: pick("views", all.views, isIn),
    relations: pick("relations", all.relations, (r) => ends(r) === 2),
  };
  const each = <T>(get: (part: (typeof parts)[Part]) => T) =>
    Object.fromEntries(PARTS.map((p) => [p, get(parts[p])])) as Record<Part, T>;
  return {
    value: {
      ...headOf(model),
      requested,
      around,
      formatted,
      ...each((p) => p.values),
      outside: {
        relations: all.relations
          .filter((r) => crosses(r.child.table, r.parent.table))
          .map((r) => ({ name: r.name, child: r.child.table, parent: r.parent.table })),
        views: sources.filter((l) => crosses(l.view, l.source)).map(({ view, source }) => ({ view, source })),
      },
      untracedViews: all.views
        .filter((v) => queryOf(model.database, v.sql).problem !== undefined)
        .map((v) => v.name),
      omitted: { ...each((p) => p.omitted), layout: Object.keys(model.layout).length },
    },
    lines: each((p) => p.lines),
  };
}

const COUNTS = {
  domains: "show.domains",
  tables: "import.tables",
  views: "import.views",
  relations: "import.relationships",
} as const satisfies Record<Part, string>;
/** モデルから来た名前。空白や記号を含んでいても、どこまでが名前か分かるようにする */
const quoted = (name: string) => ({ code: JSON.stringify(name) });

/**
 * 知らせは # で、モデルから来た行は空白で始める。モデルの中の改行は \n になり、行は増えないので、
 * 中身が知らせに見えることはない
 */
class Page {
  private readonly lines: string[] = [];
  private readonly t: Translator;
  constructor(t: Translator) {
    this.t = t;
  }
  note(text: Text): void {
    this.lines.push(`# ${this.t.say(text)}`);
  }
  add(lines: readonly string[]): void {
    this.lines.push(...lines);
  }
  toString(): string {
    return `${this.lines.map(safeLine).join("\n")}\n`;
  }
}

function writeHead(page: Page, file: string, { database, schema }: Head): void {
  const label = dialectOf({ database }).label;
  page.note(
    schema === undefined
      ? message("show.file", { file: { code: file }, database: label })
      : message("show.fileSchema", { file: { code: file }, database: label, schema: quoted(schema) }),
  );
}

function writeOmitted(page: Page, omitted: Omitted): void {
  const parts: Message[] = PARTS.filter((p) => omitted[p] > 0).map((p) =>
    message(COUNTS[p], { count: omitted[p] }),
  );
  if (omitted.layout > 0) parts.push(message("show.layout"));
  if (parts.length > 0) page.note(message("show.omitted", { parts }));
}

export function writeListing(listing: Listing, file: string, t: Translator): string {
  const page = new Page(t);
  writeHead(page, file, listing);
  const rows = (items: readonly Listed[]) =>
    items.map(({ name, logicalName, columns }) => {
      const names = logicalName === undefined ? [name] : [name, logicalName];
      return `  ${names.map((n) => JSON.stringify(n)).join(" ")} ${columns}`;
    });
  page.note(message("show.listedTables", { count: listing.tables.length }));
  page.add(rows(listing.tables));
  if (listing.views.length > 0) {
    page.note(message("show.listedViews", { count: listing.views.length }));
    page.add(rows(listing.views));
  }
  writeOmitted(page, listing.omitted);
  page.note(message("show.more"));
  return page.toString();
}

/** format は、整えるコマンドの書き方 */
export function writeExcerpt(
  { value, lines }: ReturnType<typeof excerptOf>,
  file: string,
  format: string,
  t: Translator,
): string {
  const page = new Page(t);
  writeHead(page, file, value);
  const names = value.requested.map(quoted);
  page.note(
    value.around === 0
      ? message("show.requested", { names })
      : message("show.requestedAround", { names, count: value.around }),
  );
  page.note(message("show.legend"));
  if (!value.formatted) page.note(message("show.notFormatted", { command: format }));
  const changed = PARTS.flatMap((p) => lines[p]).filter((line) => safeLine(line) !== line).length;
  if (changed > 0) page.note(message("show.escaped", { count: changed }));
  for (const part of PARTS) {
    if (value[part].length === 0) continue;
    page.note(message(COUNTS[part], { count: value[part].length }));
    page.add(lines[part]);
  }
  const { relations, views } = value.outside;
  if (relations.length > 0) page.note(message("show.outsideRelations", { count: relations.length }));
  for (const { name, child, parent } of relations) {
    page.note(message("show.relation", { name: quoted(name), child: quoted(child), parent: quoted(parent) }));
  }
  if (views.length > 0) page.note(message("show.outsideViews", { count: views.length }));
  for (const { view, source } of views) {
    page.note(message("show.view", { view: quoted(view), source: quoted(source) }));
  }
  if (value.untracedViews.length > 0) {
    page.note(message("show.untraced", { views: value.untracedViews.map(quoted) }));
  }
  writeOmitted(page, value.omitted);
  return page.toString();
}
