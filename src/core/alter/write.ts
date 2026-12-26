// 選んだ変更を SQL にし、含めていない変更を、理由と一緒にコメントと要約に書く。DB には流さない。
import type { Difference, Note } from "../compare/diff.ts";
import { idName } from "../compare/diff.ts";
import { placeOf } from "../compare/report.ts";
import { safeLine, visible } from "../compare/safe-text.ts";
import {
  addForeignKey,
  columnLine,
  comments,
  createIndex,
  createTable,
  ident,
  type Qualify,
} from "../dialects/postgresql/ddl.ts";
import { canonicalType, isSerial, referenceType } from "../dialects/postgresql/types.ts";
import {
  type Column,
  compare,
  type Index,
  type Model,
  type Relation,
  resolveType,
  type Table,
} from "../model.ts";
import { describeAction, type Risk } from "./judge.ts";
import type { Alteration, Omitted } from "./plan.ts";
import { widening } from "./values.ts";

/** 止めずに変える手順の文書 */
export const GUIDE = "docs/safe-changes.md";

const RISKS: readonly [Risk, label: string][] = [
  ["loses", "失う"],
  ["mayFail", "失敗しうる"],
  ["cannot", "作れない"],
  ["rename", "改名かもしれない"],
  ["unsure", "言い切れない"],
  ["outside", "対象外"],
];
const riskLabel = (risk: Risk): string => RISKS.find(([r]) => r === risk)?.[1] ?? risk;

interface Step {
  /** 変えるテーブル。前のものと違えば、見出しを書く */
  table: string;
  title: string;
  /** 表を止める時間の注意 */
  time?: string;
  /** 止まる時間が、行の数で延びるか */
  slow?: true;
  sql: string[];
}

export interface Written {
  sql: string;
  /** 画面に出す要約。SQL を書いた場所は、呼ぶ側が書く */
  summary: string;
}

const place = (d: Difference): string => visible(placeOf(d.table, d.name));
const ORDER = ["table", "column", "index", "relation"];
const FIELDS = [undefined, "notNull", "type", "default"];

/** 流す順番に並べた変更 */
function stepsOf(a: Alteration, transaction: boolean): Step[] {
  const { mine, schema } = a;
  // 探し先の設定で、別のスキーマを変えてしまわないように、いつもスキーマを書く
  const qualify: Qualify = (name) => `${ident(schema)}.${ident(name)}`;
  const known: Model = {
    ...mine,
    domains: [],
    tables: mine.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => {
        const type = resolveType(mine, c);
        return { ...c, domain: undefined, type: a.judge.typeText(type) ?? type };
      }),
    })),
  };
  const tableOf = (name: string) => known.tables.find((t) => t.name === name) as Table;
  const places = new Map(
    mine.tables.flatMap((t) => t.columns.map((c, i) => [JSON.stringify([t.name, c.name]), i] as const)),
  );
  const rank = (d: Difference) => [
    ORDER.indexOf(d.object),
    d.object === "table" ? d.name : (d.table ?? ""),
    FIELDS.indexOf(d.field),
    places.get(JSON.stringify([d.table, d.name])) ?? 0,
    d.name,
  ];
  const sorted = a.included.toSorted((x, y) => {
    const [p, q] = [rank(x), rank(y)];
    for (let i = 0; i < p.length; i++) {
      const [m, n] = [p[i], q[i]];
      const order = typeof m === "number" ? m - (n as number) : compare(String(m), String(n));
      if (order !== 0) return order;
    }
    return 0;
  });
  const altered = new Set(sorted.filter((d) => d.object === "column").map((d) => d.table));

  return sorted.map((d): Step => {
    const table = d.table ?? d.name;
    const alter = `ALTER TABLE ${qualify(table)}`;
    const title = `${place(d)}: ${visible(describeAction(d))}`;
    if (d.object === "table") {
      const t = tableOf(d.name);
      const indexes = (t.indexes ?? []).map((i) => createIndex(t, i, qualify));
      return { table, title, sql: [createTable(known, t, qualify), ...comments(t, qualify), ...indexes] };
    }
    if (d.object === "relation") {
      const r = d.mine as Relation;
      const parent = visible(idName(r.parent.table));
      const isNew = a.included.some((x) => x.object === "table" && x.name === r.parent.table);
      return {
        table,
        title,
        ...(isNew
          ? {}
          : {
              time: `${parent} に書き込んでいる処理が終わるのを待ち、その間は ${parent} への書き込みも止まります`,
            }),
        sql: [addForeignKey(r, qualify)],
      };
    }
    if (d.object === "index") {
      const also = transaction && altered.has(table);
      return {
        table,
        title,
        time: also
          ? "作り終わるまで、この表に書き込めません。同じトランザクションで表も変えるので、読むこともできません"
          : "作り終わるまで、この表に書き込めません(読むことはできます)",
        slow: true,
        sql: [createIndex({ name: table }, d.mine as Index, qualify)],
      };
    }
    const c = tableOf(table).columns.find((x) => x.name === d.name) as Column;
    const column = `${alter} ALTER COLUMN ${ident(c.name)}`;
    if (d.op === "remove") {
      const described = comments(
        { ...tableOf(table), logicalName: undefined, comment: undefined, columns: [c] },
        qualify,
      );
      return { table, title, sql: [`${alter} ADD COLUMN ${columnLine(known, c)};`, ...described] };
    }
    if (d.field === "notNull") return { table, title, sql: [`${column} DROP NOT NULL;`] };
    if (d.field === "default")
      return {
        table,
        title,
        sql: [c.default === undefined ? `${column} DROP DEFAULT;` : `${column} SET DEFAULT ${c.default};`],
      };
    const [from, to] = [String(d.theirs), String(c.type)];
    const near = [...mine.relations, ...a.now.relations].flatMap((r) =>
      [r.child, r.parent].some((e) => e.table === table && e.columns.includes(c.name))
        ? [r.child.table, r.parent.table]
        : [],
    );
    const others = [...new Set(near)].filter((n) => n !== table).map((n) => visible(idName(n)));
    const also = others.length > 0 ? `。外部キーでつながる ${others.join("、")} も止まります` : "";
    const rewrite = widening(from, to) === "rewrite";
    const sequence = isSerial(to) ? a.judge.sequenceOf(table, c.name) : undefined;
    const base = isSerial(to) ? referenceType(canonicalType(to)) : to;
    return {
      table,
      title,
      ...(rewrite
        ? {
            time: `表の全部の行を書き直します。終わるまで、この表は読み書きできません${also}`,
            slow: true as const,
          }
        : also === ""
          ? {}
          : { time: `外部キーを確かめ直すことがあります${also}`, slow: true as const }),
      sql: [
        `${column} TYPE ${base};`,
        ...(sequence === undefined ? [] : [`ALTER SEQUENCE ${sequence} AS ${base};`]),
      ],
    };
  });
}

/** その表の、図にできない定義 */
function hiddenIn(a: Alteration, table: string): string | undefined {
  const mine = (n: Note) => n.name === table || n.name.startsWith(`${table}.`);
  const kinds = new Map<string, Set<string>>();
  const add = (kind: string, name: string) => kinds.set(kind, (kinds.get(kind) ?? new Set()).add(name));
  for (const n of a.notes) if (n.review && mine(n)) add(n.kind, n.name);
  for (const u of a.facts.uses)
    if (u.table === table && !["ビュー", "外部キー", "生成列"].includes(u.kind))
      add(u.kind, `${table}.${u.name}`);
  if (kinds.size === 0) return undefined;
  return [...kinds].map(([kind, names]) => `${kind} ${names.size} 件`).join("、");
}

const reasonOf = ({ difference: d, reason }: Omitted): string =>
  `${place(d)}: ${visible(describeAction(d))}。${visible(reason)}`;

const RENAME_HELP = [
  "改名なら、名前を変える文(ALTER TABLE … RENAME)を自分で流してから、もう一度作ってください。",
  "別のものなら、足す文を自分で流すと、次からは候補になりません。",
];

function grouped(a: Alteration): [label: string, items: Omitted[]][] {
  return RISKS.map(([risk]): [string, Omitted[]] => [
    riskLabel(risk),
    a.omitted.filter((o) => o.risk === risk),
  ]).filter(([, items]) => items.length > 0);
}

export function writeAlteration(a: Alteration, options: { transaction: boolean }): Written {
  const steps = stepsOf(a, options.transaction);
  const left = a.omitted.length;
  const name = visible(a.mine.name);
  const transaction = options.transaction && steps.length > 0;
  const slow = steps.filter((s) => s.slow);
  const needsGuide = a.omitted.some((o) => o.guide) || slow.length > 0;
  const guide = `止めずに変える手順: ${GUIDE}`;
  const together = transaction && slow.length > 0 && new Set(steps.map((s) => s.table)).size > 1;
  const TOGETHER =
    "1 つのトランザクションで流すので、先に変えた表も、最後の COMMIT まで止まったままになります";

  const lines: string[] = [
    `-- DB を、モデル ${name} に合わせる SQL(PostgreSQL、スキーマ ${visible(idName(a.schema))})`,
    "-- kasasagi は、この SQL を DB に流していません。読んで確かめ、写しを取ってから流してください。",
    "-- 作ったあとに DB が変わっていれば、作り直してください。",
  ];
  if (steps.length > 0)
    lines.push(
      "-- どの変更も、ほかの処理が終わるのを待つ間、表への読み書きを止めます。先に lock_timeout を設定してください。",
    );
  if (left > 0)
    lines.push(`-- 注意: 含めていない変更が ${left} 件あります。流しても、その違いは残ります(末尾に一覧)。`);
  if (needsGuide) lines.push(`-- ${guide}`);
  if (together) lines.push(`-- [時間] ${TOGETHER}。`);
  if (steps.length === 0) lines.push("", "-- SQL にした変更はありません。");
  if (transaction) lines.push("", "BEGIN;");
  let table: string | undefined;
  for (const s of steps) {
    lines.push("");
    if (s.table !== table) {
      const hidden = a.now.tables.some((t) => t.name === s.table) ? hiddenIn(a, s.table) : undefined;
      if (hidden)
        lines.push(
          `-- ${visible(idName(s.table))}: この表には、図にできない定義があります: ${visible(hidden)}`,
        );
      table = s.table;
    }
    lines.push(`-- ${s.title}`);
    if (s.time) lines.push(`-- [時間] ${s.time}`);
    lines.push(...s.sql);
  }
  if (transaction) lines.push("", "COMMIT;");
  if (left > 0) {
    lines.push("", `-- 含めていない変更 ${left} 件`);
    for (const [label, items] of grouped(a))
      for (const o of items) lines.push(`--   [${label}] ${reasonOf(o)}`);
    if (a.omitted.some((o) => o.risk === "rename")) lines.push(...RENAME_HELP.map((l) => `--   ${l}`));
  }

  const out: string[] = [];
  if (steps.length > 0) {
    out.push(`SQL にした変更 ${steps.length} 件`);
    for (const s of steps) out.push(`  - ${s.title}`, ...(s.time ? [`      [時間] ${s.time}`] : []));
    if (together) out.push(`  [時間] ${TOGETHER}`);
  } else out.push("SQL にした変更はありません");
  if (left > 0) {
    out.push("", `SQL に含めていない変更 ${left} 件(流しても、この違いは残ります)`);
    for (const [label, items] of grouped(a)) {
      out.push(`  ${label} ${items.length} 件`);
      for (const o of items) out.push(`    - ${reasonOf(o)}`);
      if (items[0]?.risk === "rename") out.push(...RENAME_HELP.map((l) => `      ${l}`));
    }
  } else out.push("", "比べた範囲では、ほかに違いはありません");
  const notes = a.notes.filter((n) => n.review);
  if (notes.length > 0) {
    out.push("", `図にできないので、比べていない定義 ${notes.length} 件`);
    for (const n of notes) out.push(`  - ${n.kind} ${visible(n.name)}`);
  }
  if (needsGuide) out.push("", guide);
  return { sql: `${lines.join("\n")}\n`, summary: `${out.map(safeLine).join("\n")}\n` };
}
