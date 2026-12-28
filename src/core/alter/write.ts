// 選んだ変更を SQL にし、含めていない変更を、理由と一緒にコメントと要約に書く。DB には流さない。
import type { Language } from "../../i18n/languages.ts";
import { type Message, message, type Text, translator } from "../../i18n/message.ts";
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

/** 一覧に出す順番 */
const RISKS: readonly Risk[] = ["loses", "mayFail", "cannot", "rename", "unsure", "outside"];
const riskLabel = (risk: Risk): Message => message(`risk.${risk}`);

export interface WriteOptions {
  transaction: boolean;
  /** 止めずに変える手順の文書の URL */
  guide: string;
  language: Language;
}
export interface Written {
  sql: string;
  /** 画面に出す要約。SQL を書いた場所は、呼ぶ側が書く */
  summary: string;
}

/**
 * SQL のコメントの 1 行。コメントは、必ずここで書く。
 * 改行や制御文字は見える形に直すので、訳、名前、DB の文に何が入っていても、コメントの外には出ない
 */
export const comment = (text: string): string => `-- ${visible(text)}`;

/** その表の、図にできない定義 */
function hiddenIn(a: Alteration, table: string): Message[] {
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
  const label = { ...KIND_NAMES, ...NOTE_NAMES };
  return [...kinds].map(([kind, names]) =>
    message("sql.hiddenKind", { kind: label[kind], count: names.size }),
  );
}

const reasonOf = ({ difference: d, reason }: Omitted): Message =>
  message("common.sentences", {
    before: message("common.at", { place: placeOf(d.table, d.name), text: describeAction(d) }),
    after: reason,
  });

/** 指定を並べる。そのまま打てるように、空白で区切る */
const optionsFor = (ids: readonly string[]): string => ids.map(includeOption).join(" ");

/** 改名の候補の決め方。指定しても SQL にできないものは、案内しない */
function renameHelp(a: Alteration): Message[] {
  const lines = a.candidates.flatMap((c) => {
    const ids = c.ids.flatMap((id) => a.omitted.find((o) => o.difference.id === id)?.include ?? []);
    const options = optionsFor([...new Set(ids)]);
    return [
      message("sql.isRename", { option: renameOption(c) }),
      ...(ids.length > 0 ? [message(ids.length > 1 ? "sql.isOtherEither" : "sql.isOther", { options })] : []),
    ];
  });
  return lines.length === 0 ? [] : [message("sql.decide"), ...lines];
}

/** 含めていない変更を、SQL にする指定 */
const includeHelp = (o: Omitted): Message[] =>
  o.include === undefined || o.risk === "rename"
    ? []
    : [message("summary.include", { options: optionsFor(o.include) })];

/** 指定して含めた変更の、流す前に確かめることと、件数では分からないこと。文字列は、写して流す SELECT 文 */
function checksOf(a: Alteration, s: Step): (Message | { select: string })[] {
  if (!s.held) return [];
  const { counts = [], beyond = [], fine } = s.checks ?? {};
  const lines: (Message | { select: string })[] = [];
  // 件数で分からないことが残るなら、0 件でも流せるとは言わない
  const label = beyond.length > 0 ? "sql.checkPartly" : "sql.check";
  for (const c of counts) lines.push(message(label, { text: c.text }), { select: c.sql });
  if (fine) lines.push(message("sql.fine"));
  for (const text of beyond) lines.push(message("sql.beyond", { text }));
  if (!fine && counts.length + beyond.length === 0) lines.push(message("sql.noCount"));
  const hidden = [s.table, s.difference?.object === "relation" ? parentOf(s.difference) : undefined].filter(
    (t) => t !== undefined && a.facts.rowSecurity.has(t),
  );
  if (counts.length > 0 && hidden.length > 0) lines.push(message("sql.rowSecurity"));
  return lines;
}
const parentOf = (d: Difference): string | undefined =>
  (d.mine as { parent?: { table: string } } | undefined)?.parent?.table;

const grouped = (a: Alteration): [risk: Risk, items: Omitted[]][] =>
  RISKS.map((risk): [Risk, Omitted[]] => [risk, a.omitted.filter((o) => o.risk === risk)]).filter(
    ([, items]) => items.length > 0,
  );

/** SQL と要約の両方に書くこと */
interface Overview {
  a: Alteration;
  steps: Step[];
  /** 指定して含めた、危険な変更 */
  risky: Step[];
  /** 止めずに変える手順への案内 */
  guide: Message | undefined;
  /** 先に変えた表も、最後まで止まったままになる */
  together: boolean;
  transaction: boolean;
}

export function writeAlteration(a: Alteration, options: WriteOptions): Written {
  const steps = stepsOf(a, options.transaction);
  const transaction = options.transaction && steps.length > 0;
  const slow = steps.some((s) => s.slow);
  const overview: Overview = {
    a,
    steps,
    risky: steps.filter((s) => s.held),
    guide: slow || a.omitted.some((o) => o.guide) ? message("sql.guide", { url: options.guide }) : undefined,
    together: transaction && slow && new Set(steps.map((s) => s.table)).size > 1,
    transaction,
  };
  const { say } = translator(options.language);
  return { sql: writeSql(overview, say), summary: writeSummary(overview, say) };
}

type Say = (text: Text) => string;

function writeSql({ a, steps, risky, guide, together, transaction }: Overview, say: Say): string {
  const lines: string[] = [];
  const note = (text: Text, indent = "") => lines.push(comment(`${indent}${say(text)}`));
  const labeled = (risk: Risk, text: Text, indent = "") =>
    note(message("sql.labeled", { risk: riskLabel(risk), text }), indent);
  const left = a.omitted.length;

  note(message("sql.title", { name: a.mine.name, schema: idName(a.schema) }));
  note(message("sql.notRun"));
  note(message("sql.stale"));
  if (steps.length > 0) note(message("sql.locks"));
  if (left > 0) note(message("sql.left", { count: left }));
  if (risky.length > 0) {
    note(message("sql.risky", { count: risky.length }));
    note(message("sql.riskyCheck"), "  ");
    if (risky.some((s) => (s.checks?.beyond.length ?? 0) > 0)) note(message("sql.riskyBeyond"), "  ");
  }
  if (guide) note(guide);
  if (together)
    note(
      message("sql.time", { text: message("common.sentence", { sentence: message("time.untilCommit") }) }),
    );
  if (steps.length === 0) {
    lines.push("");
    note(message("sql.empty"));
  }
  if (transaction) lines.push("", "BEGIN;");
  let table: string | undefined;
  for (const s of steps) {
    lines.push("");
    if (s.table !== table) {
      const items = a.now.tables.some((t) => t.name === s.table) ? hiddenIn(a, s.table) : [];
      if (items.length > 0) note(message("sql.hidden", { table: idName(s.table), items }));
      table = s.table;
    }
    note(s.title);
    if (s.held) labeled(s.held.risk, s.held.reason);
    for (const line of checksOf(a, s)) {
      if ("select" in line) lines.push(comment(`  ${line.select}`));
      else note(line);
    }
    for (const text of s.after ?? []) note(text);
    if (s.time) note(message("sql.time", { text: s.time }));
    lines.push(...s.sql);
  }
  if (transaction) lines.push("", "COMMIT;");
  if (left > 0) {
    lines.push("");
    note(message("sql.leftList", { count: left }));
    for (const [risk, items] of grouped(a)) for (const o of items) labeled(risk, reasonOf(o), "  ");
    if (a.omitted.some((o) => o.risk === "rename")) for (const l of renameHelp(a)) note(l, "  ");
  }
  return `${lines.join("\n")}\n`;
}

function writeSummary({ a, steps, risky, guide, together }: Overview, say: Say): string {
  const lines: string[] = [];
  const add = (text: Text, indent = "") => lines.push(`${indent}${say(text)}`);
  if (steps.length > 0) {
    add(message("summary.included", { count: a.included.length }));
    for (const s of steps) {
      add(s.title, "  - ");
      if (s.held)
        add(message("sql.labeled", { risk: riskLabel(s.held.risk), text: s.held.reason }), "      ");
      for (const text of s.after ?? []) add(text, "      ");
      if (s.time) add(message("sql.time", { text: s.time }), "      ");
    }
    if (risky.some((s) => (s.checks?.counts.length ?? 0) > 0)) add(message("summary.checks"), "  ");
    if (risky.some((s) => (s.checks?.beyond.length ?? 0) > 0)) add(message("summary.beyond"), "  ");
    if (together) add(message("sql.time", { text: message("time.untilCommit") }), "  ");
  } else add(message("summary.none"));
  lines.push("");
  if (a.omitted.length > 0) {
    add(message("summary.left", { count: a.omitted.length }));
    for (const [risk, items] of grouped(a)) {
      add(message("summary.group", { risk: riskLabel(risk), count: items.length }), "  ");
      for (const o of items) {
        add(reasonOf(o), "    - ");
        for (const l of includeHelp(o)) add(l, "        ");
      }
      if (risk === "rename") for (const l of renameHelp(a)) add(l, "      ");
    }
  } else add(message("summary.same"));
  const notes = a.notes.filter((n) => n.review);
  if (notes.length > 0) {
    lines.push("");
    add(message("summary.notDrawn", { count: notes.length }));
    for (const n of notes) {
      const { kind, name } = noteText(n);
      add(message("use.named", { kind, name }), "  - ");
    }
  }
  if (guide) {
    lines.push("");
    add(guide);
  }
  return `${lines.map(safeLine).join("\n")}\n`;
}

/** ほかのプログラムが読むための結果 */
export function alterationJson(a: Alteration, sql: string, file: string, language: Language): unknown {
  const { say } = translator(language);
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
        action: say(describeAction(d)),
        ...(s?.held
          ? {
              reason: say(s.held.reason),
              checks: (s.checks?.counts ?? []).map((c) => ({ ...c, text: say(c.text) })),
              notes: [...(s.checks?.beyond ?? []), ...(s.after ?? [])].map(say),
            }
          : {}),
      };
    }),
    omitted: a.omitted.map((o) => ({
      id: o.difference.id,
      risk: o.risk,
      action: say(describeAction(o.difference)),
      reason: say(o.reason),
      include: o.include ?? [],
    })),
    renameCandidates: a.candidates.map(({ ids: _, ...c }) => c),
    notCompared: a.notes
      .filter((n) => n.review)
      .map((n) => {
        const { kind, name, detail } = noteText(n);
        return { code: n.code, kind: say(kind), name: say(name), detail: say(detail) };
      }),
  };
}
