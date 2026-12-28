// 選んだ変更を SQL にし、含めていない変更を、理由と一緒にコメントと要約に書く。DB には流さない。
import type { Difference, Note } from "../compare/diff.ts";
import { idName } from "../compare/diff.ts";
import { noteText, placeOf } from "../compare/report.ts";
import { safeLine, visible } from "../compare/safe-text.ts";
import { NOTE_NAMES } from "../dialects/note-text.ts";
import type { NoteCode } from "../dialects/notes.ts";
import type { UseKind } from "./facts.ts";
import { describeAction, KIND_NAMES, type Risk } from "./judge.ts";
import { includeOption, renameOption } from "./options.ts";
import type { Alteration, Omitted } from "./plan.ts";
import { type Step, stepsOf } from "./steps.ts";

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

export interface Written {
  sql: string;
  /** 画面に出す要約。SQL を書いた場所は、呼ぶ側が書く */
  summary: string;
}

const place = (d: Difference): string => visible(placeOf(d.table, d.name));

/** その表の、図にできない定義 */
function hiddenIn(a: Alteration, table: string): string | undefined {
  // 知らせは、改名する前の名前で書かれている
  const old = a.renamed.oldTable(table);
  const mine = (n: Note) => n.name === old || n.name.startsWith(`${old}.`);
  type Kind = NoteCode | UseKind;
  const kinds = new Map<Kind, Set<string>>();
  const add = (kind: Kind, name: string) => kinds.set(kind, (kinds.get(kind) ?? new Set()).add(name));
  for (const n of a.notes) if (n.review && mine(n)) add(n.code, n.name);
  for (const u of a.facts.uses)
    if (u.table === table && !["view", "foreignKey", "generatedColumn"].includes(u.kind))
      add(u.kind, `${old}.${u.name}`);
  if (kinds.size === 0) return undefined;
  const label = { ...KIND_NAMES, ...NOTE_NAMES };
  return [...kinds].map(([kind, names]) => `${label[kind]} ${names.size} 件`).join("、");
}

const reasonOf = ({ difference: d, reason }: Omitted): string =>
  `${place(d)}: ${visible(describeAction(d))}。${visible(reason)}`;

/** 改名の候補の決め方。指定しても SQL にできないものは、案内しない */
function renameHelp(a: Alteration): string[] {
  const lines = a.candidates.flatMap((c) => {
    const ids = c.ids.flatMap((id) => a.omitted.find((o) => o.difference.id === id)?.include ?? []);
    return [
      `改名なら ${renameOption(c)}`,
      ...(ids.length > 0
        ? [
            `別のものなら ${[...new Set(ids)].map(includeOption).join(" ")}${ids.length > 1 ? "(片方だけでもよい)" : ""}`,
          ]
        : []),
    ];
  });
  return lines.length === 0 ? [] : ["どちらかを決めて、指定を足してください。まとめて付けられます", ...lines];
}

/** 含めていない変更を、SQL にする指定 */
const includeHelp = (o: Omitted): string[] =>
  o.include === undefined || o.risk === "rename"
    ? []
    : [`含めるには ${o.include.map(includeOption).join(" ")}`];

/** 指定して含めた変更の、危険と、流す前に確かめること */
function warningsOf(a: Alteration, s: Step): string[] {
  if (!s.held) return [];
  const { counts = [], beyond = [], fine } = s.checks ?? {};
  const lines = [`[${riskLabel(s.held.risk)}] ${visible(s.held.reason)}`];
  // 件数で分からないことが残るなら、0 件でも流せるとは言わない
  const label = beyond.length > 0 ? "確かめる(0 件でも、下の注意が残ります)" : "確かめる(0 件ならよい)";
  for (const c of counts) lines.push(`${label}: ${c.text}`, `  ${c.sql}`);
  if (fine) lines.push("この型の組では、どの行の値も変わらず、値のために失敗することもありません");
  for (const b of beyond) lines.push(`注意: ${visible(b)}`);
  if (!fine && counts.length + beyond.length === 0) lines.push("行の数では確かめられません");
  const hidden = [s.table, s.difference?.object === "relation" ? parentOf(s.difference) : undefined].filter(
    (t) => t !== undefined && a.facts.rowSecurity.has(t),
  );
  if (counts.length > 0 && hidden.length > 0)
    lines.push(
      "行レベルセキュリティのある表です。見えない行は数えられないので、先に SET row_security = off; を流してください",
    );
  return lines;
}
const parentOf = (d: Difference): string | undefined =>
  (d.mine as { parent?: { table: string } } | undefined)?.parent?.table;

function grouped(a: Alteration): [label: string, items: Omitted[]][] {
  return RISKS.map(([risk]): [string, Omitted[]] => [
    riskLabel(risk),
    a.omitted.filter((o) => o.risk === risk),
  ]).filter(([, items]) => items.length > 0);
}

export function writeAlteration(a: Alteration, options: { transaction: boolean }): Written {
  const steps = stepsOf(a, options.transaction);
  const risky = steps.filter((s) => s.held);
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
  if (risky.length > 0)
    lines.push(
      `-- 注意: 指定して含めた、データを失うか失敗しうる変更が ${risky.length} 件あります。`,
      "--   SELECT 文があれば、流す前に確かめてください。確かめたあとの書き込みで、結果が変わることもあります。",
      ...(risky.some((s) => (s.checks?.beyond.length ?? 0) > 0)
        ? ["--   「注意」と書いたことは、件数が 0 でも確かめられていません。"]
        : []),
    );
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
    lines.push(`-- ${s.title}`, ...warningsOf(a, s).map((l) => `-- ${l}`));
    for (const text of s.after ?? []) lines.push(`-- ${visible(text)}`);
    if (s.time) lines.push(`-- [時間] ${s.time}`);
    lines.push(...s.sql);
  }
  if (transaction) lines.push("", "COMMIT;");
  if (left > 0) {
    lines.push("", `-- 含めていない変更 ${left} 件`);
    for (const [label, items] of grouped(a))
      for (const o of items) lines.push(`--   [${label}] ${reasonOf(o)}`);
    if (a.omitted.some((o) => o.risk === "rename"))
      lines.push(...renameHelp(a).map((l) => `--   ${visible(l)}`));
  }

  const out: string[] = [];
  if (steps.length > 0) {
    out.push(`SQL にした変更 ${a.included.length} 件`);
    for (const s of steps) {
      out.push(`  - ${s.title}`);
      if (s.held) out.push(`      [${riskLabel(s.held.risk)}] ${s.held.reason}`);
      for (const text of s.after ?? []) out.push(`      ${text}`);
      if (s.time) out.push(`      [時間] ${s.time}`);
    }
    if (risky.some((s) => (s.checks?.counts.length ?? 0) > 0))
      out.push("  流す前に確かめる SELECT 文を、SQL の中のコメントに書いています");
    if (risky.some((s) => (s.checks?.beyond.length ?? 0) > 0))
      out.push("  件数では確かめられないことも、SQL の中に「注意」と書いています");
    if (together) out.push(`  [時間] ${TOGETHER}`);
  } else out.push("SQL にした変更はありません");
  if (left > 0) {
    out.push("", `SQL に含めていない変更 ${left} 件(流しても、この違いは残ります)`);
    for (const [label, items] of grouped(a)) {
      out.push(`  ${label} ${items.length} 件`);
      for (const o of items) out.push(`    - ${reasonOf(o)}`, ...includeHelp(o).map((l) => `        ${l}`));
      if (items[0]?.risk === "rename") out.push(...renameHelp(a).map((l) => `      ${l}`));
    }
  } else out.push("", "比べた範囲では、ほかに違いはありません");
  const notes = a.notes.filter((n) => n.review);
  if (notes.length > 0) {
    out.push("", `図にできないので、比べていない定義 ${notes.length} 件`);
    for (const n of notes) out.push(`  - ${noteText(n).kind} ${visible(noteText(n).name)}`);
  }
  if (needsGuide) out.push("", guide);
  return { sql: `${lines.join("\n")}\n`, summary: `${out.map(safeLine).join("\n")}\n` };
}

/** ほかのプログラムが読むための結果 */
export function alterationJson(a: Alteration, sql: string, file: string): unknown {
  const steps = new Map(
    stepsOf(a, true).flatMap((s) => (s.difference && s.held ? [[s.difference.id, s] as const] : [])),
  );
  return {
    outputVersion: 1,
    result: a.omitted.length > 0 ? "partial" : a.included.length > 0 ? "complete" : "same",
    mine: { file },
    theirs: { kind: "database", database: a.mine.database, schema: a.schema },
    sql,
    included: a.included.map((d) => {
      const s = steps.get(d.id);
      return {
        id: d.id,
        risk: s?.held?.risk ?? "safe",
        action: describeAction(d),
        ...(s?.held
          ? {
              reason: s.held.reason,
              checks: s.checks?.counts ?? [],
              notes: [...(s.checks?.beyond ?? []), ...(s.after ?? [])],
            }
          : {}),
      };
    }),
    omitted: a.omitted.map((o) => ({
      id: o.difference.id,
      risk: o.risk,
      action: describeAction(o.difference),
      reason: o.reason,
      include: o.include ?? [],
    })),
    renameCandidates: a.candidates.map(({ ids: _, ...c }) => c),
    notCompared: a.notes.filter((n) => n.review).map((n) => ({ code: n.code, ...noteText(n) })),
  };
}
