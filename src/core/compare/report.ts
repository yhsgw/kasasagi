// 比べた結果を、読む人のための文字と markdown、プログラムのための JSON にする。
// 1 件ごとの言葉は、画面の一覧でも使う。文は鍵と値の組で持ち、DB から来た値は { code } にして地の文と分ける。
import type { Language } from "../../i18n/languages.ts";
import {
  type Code,
  type Message,
  message,
  type PlainKey,
  paragraph,
  sentences,
  type Text,
  type Translator,
  translator,
} from "../../i18n/message.ts";
import { dialectOf } from "../dialects/index.ts";
import { detailText, NOTE_NAMES, targetText } from "../dialects/note-text.ts";
import { TOLD_ONLY } from "../dialects/notes.ts";
import type { Column, Database, Index, PrimaryKey, Relation, Table, View } from "../model.ts";
import { type Difference, idName, type Note, type ObjectKind } from "./diff.ts";
import type { Ignored, Report, Target } from "./evaluate.ts";
import type { RenameCandidate } from "./renames.ts";
import { safeJson, safeLine, visible } from "./safe-text.ts";

export type Format = "text" | "json" | "markdown";

export function formatReport(report: Report, format: Format, language: Language): string {
  return format === "json" ? toJson(report, language) : toText(report, format === "markdown", language);
}

/** 知らせるだけの定義か、調べていないものがあるか。あれば「見つかりませんでした」とは書かない */
export const hasTold = (information: readonly Note[]): boolean =>
  information.some((n) => n.code === "notChecked" || TOLD_ONLY.includes(n.code));

/** 図にできないものの、人が読む文。説明は、1 件ずつ行を分ける */
export const noteText = (n: Note): { kind: Message; name: Text; detail: Text } => ({
  kind: NOTE_NAMES[n.code],
  name: targetText(n),
  detail:
    n.details
      .map(detailText)
      .reduce<Text | undefined>(
        (first, second) => (first === undefined ? second : message("common.lines", { first, second })),
        undefined,
      ) ?? "",
});

/** 図にできないものの、JSON での形 */
export interface NoteJson {
  id: string;
  kind: Note["code"];
  name: string;
  detail: string;
}
export const noteJson = (n: Note, { say }: Pick<Translator, "say">): NoteJson => {
  const { name, detail } = noteText(n);
  return { id: n.id, kind: n.code, name: say(name), detail: say(detail) };
};

function toJson(r: Report, language: Language): string {
  const note = (n: Note) => noteJson(n, translator(language));
  return safeJson({
    outputVersion: 1,
    result: r.result,
    mine: r.mine,
    theirs: r.theirs,
    differences: r.differences.map((d) => ({ ...d, ...(d.because ? { because: note(d.because) } : {}) })),
    renameCandidates: r.renameCandidates,
    notCompared: r.notCompared.map(note),
    information: r.information.map(note),
    reviewed: r.reviewed.length,
    unusedReviews: r.unusedReviews,
    ignored: r.ignored,
    moved: r.moved,
  });
}

const FIELDS: Readonly<Record<string, PlainKey>> = {
  name: "field.name",
  schema: "field.schema",
  type: "field.type",
  notNull: "field.notNull",
  default: "field.default",
  identity: "field.identity",
  description: "field.description",
  columnOrder: "field.columnOrder",
  partitionBy: "field.partitionBy",
  clusterBy: "field.clusterBy",
  materialized: "field.materialized",
  security: "field.security",
  checkOption: "field.checkOption",
  autoRefresh: "field.autoRefresh",
  refreshMinutes: "field.refreshMinutes",
  stalenessMinutes: "field.stalenessMinutes",
  nonIncremental: "field.nonIncremental",
  noData: "field.noData",
  columns: "field.columns",
  sql: "field.sql",
  childCardinality: "field.childCardinality",
};
/** 項目の名前。知らない項目は、そのままの名前で出す */
export const fieldLabel = (field: string): Text => {
  const key = FIELDS[field];
  return key === undefined ? field : message(key);
};
export const objectLabel = (object: ObjectKind): Message => message(`object.${object}`);

const MAX_VALUE = 200;
const shorten = (text: string) => (text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text);

/** 文字としてそのまま出すか、markdown のコードにするか */
function painter(markdown: boolean): (text: string) => string {
  if (!markdown) return (text) => visible(shorten(text));
  return (text) => {
    const code = visible(shorten(text));
    const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((s) => s.length));
    // コードの中では、呼びかけ、リンク、HTML は働かない
    return longest === 0 ? `\`${code}\`` : `${"`".repeat(longest + 1)} ${code} ${"`".repeat(longest + 1)}`;
  };
}

const list = (names: readonly string[]) => `(${names.map(idName).join(", ")})`;

/** カラムの中身を、1 行で書く */
const describeColumn = ({ domain, type, notNull, default: initial }: Partial<Column>): string =>
  [domain ?? type, notNull ? "NOT NULL" : "", initial === undefined ? "" : `DEFAULT ${initial}`]
    .filter(Boolean)
    .join(" ");

/** 対象の中身を、1 行で書く。長いものや、書かなくてよいものは undefined */
function describe(object: ObjectKind, value: unknown): Text | undefined {
  switch (object) {
    case "column":
      return describeColumn(value as Column);
    case "table":
    case "view":
      return message("value.columns", { count: (value as Table | View).columns.length });
    case "primaryKey":
      return list((value as PrimaryKey).columns);
    case "unique":
    case "index": {
      const { columns, unique } = value as Index;
      const names = columns.map((c: string | Index["columns"][number]) =>
        typeof c === "string" ? idName(c) : `${idName(c.name)}${c.order === "desc" ? " desc" : ""}`,
      );
      return `${unique ? "unique " : ""}(${names.join(", ")})`;
    }
    case "relation": {
      const { child, parent, onDelete, onUpdate } = value as Relation;
      const actions = `${onDelete ? ` onDelete=${onDelete}` : ""}${onUpdate ? ` onUpdate=${onUpdate}` : ""}`;
      return `${list(child.columns)} → ${idName(parent.table)}${list(parent.columns)}${actions}`;
    }
    default:
      return undefined;
  }
}

function valueText(d: Difference, value: unknown): Text | undefined {
  if (d.field === undefined) return value === undefined ? undefined : describe(d.object, value);
  if (value === undefined || value === false) return undefined;
  if (value === true) return message("value.set");
  if (Array.isArray(value)) return list(value.map((v) => (typeof v === "string" ? v : (v as Column).name)));
  return String(value);
}

/** 両側の呼び方の組。history は手元の前の内容、disk はほかで保存された同じファイル、leftover は残っている編集と今のファイル */
export type Pair = "database" | "model" | "history" | "disk" | "leftover";
const PAIRS: Readonly<Record<Target["kind"], Pair>> = {
  database: "database",
  file: "database",
  model: "model",
  opened: "history",
  saved: "history",
  disk: "disk",
  checked: "history",
  leftover: "leftover",
};
export const pairOf = ({ kind }: Pick<Target, "kind">): Pair => PAIRS[kind];
/** 両側の呼び方 */
export const sidesOf = (theirs: Pick<Target, "kind">): Record<"mine" | "theirs", Message> => ({
  mine: message(`side.${pairOf(theirs)}.mine`),
  theirs: message(`side.${pairOf(theirs)}.theirs`),
});

/** 相手の呼び方 */
export function describeTarget(theirs: Target): Message {
  const { label: database } = dialectOf(theirs);
  const { file: name = "", moreFiles: count } = theirs;
  const file = { code: count === undefined ? name : message("target.files", { file: name, count }) };
  switch (theirs.kind) {
    case "database":
      return theirs.schema === undefined
        ? message("target.database", { database })
        : message("target.schema", { database, schema: { code: idName(theirs.schema) } });
    case "file":
      return message("target.file", { file, database });
    case "model":
      return message("target.model", { file });
    default:
      return message(`target.${theirs.kind}`);
  }
}

export interface Description {
  /** テーブルやカラムの名前 */
  place: Text;
  /** 何が違うか */
  what: Text;
  body: Text | Code;
  /** 言い切れない理由や、比べられない理由 */
  why: Message[];
}

export const placeOf = (table: string | undefined, name: string): string =>
  [table, name]
    .filter((n) => n !== undefined && n !== "")
    .map((n) => idName(n as string))
    .join(".") || "-";

export function describeDifference(
  d: Difference,
  r: Pick<Report, "theirs" | "changed">,
): Description & { place: string } {
  const pair = pairOf(r.theirs);
  const whole = (what: Message, value: unknown): Message => {
    const found = valueText({ ...d, field: undefined }, value);
    return found === undefined ? what : message("difference.withValue", { what, value: { code: found } });
  };
  const one = (value: unknown): Message | Code => {
    const found = valueText(d, value);
    return found === undefined ? message("value.none") : { code: found };
  };
  const body = (): Message => {
    if (d.op === "add") return whole(message(`difference.onlyTheirs.${pair}`), d.theirs);
    if (d.op === "remove" && d.certainty === "unreadable") return message(`difference.missing.${pair}`);
    if (d.op === "remove") return whole(message(`difference.onlyMine.${pair}`), d.mine);
    // 前の内容のほかは、どちらが新しいか分からないので、変えた向きを書かない
    if (d.op === "rename")
      return message(`difference.renamed.${pair}`, {
        mine: { code: String(d.mine) },
        theirs: { code: String(d.theirs) },
      });
    if (d.field === "sql") return message(`difference.sql.${pair}`);
    return message(`difference.values.${pair}`, { mine: one(d.mine), theirs: one(d.theirs) });
  };
  const why: Message[] = [];
  if (d.likelySame) why.push(message("difference.likelySame"));
  if (d.because) {
    const { kind, name, detail } = noteText(d.because);
    why.push(message("difference.because", { kind, detail: { code: detail || name } }));
  }
  if (d.hidden) why.push(message("difference.hidden"));
  if (r.changed.has(d.id)) why.push(message("difference.changedSince"));
  const field = d.field && d.op !== "rename" ? fieldLabel(d.field) : undefined;
  return {
    place: placeOf(d.table, d.name),
    // 主キーの場所はテーブルの名前で示すので、「名前」だけでは、テーブルの名前の違いに見える
    what:
      field === undefined
        ? objectLabel(d.object)
        : d.object === "primaryKey"
          ? message("difference.ofPrimaryKey", { field })
          : field,
    body: body(),
    why,
  };
}

export function describeNote(n: Note, r: Pick<Report, "changed">): Description {
  const { kind, name, detail } = noteText(n);
  return {
    place: name,
    what: kind,
    body: detail === "" ? message("difference.nameOnly") : { code: detail },
    why: r.changed.has(n.id) ? [message("difference.changedSince")] : [],
  };
}

/** 改名とみなす根拠。点数ではなく、言葉で出す */
export const describeReasons = (c: RenameCandidate): Message[] =>
  c.reasons.map((r) => message(`rename.${r}`));

/** 権限が足りずに見えないトリガーなどを、調べていないものとして出していなければ、見えないことがあるとだけ知らせる */
export const hidesSilently = (database: Database, information: readonly Note[]): boolean =>
  (database === "mysql" || database === "mariadb") &&
  !information.some((n) => n.code === "notChecked" && ["trigger", "event", "routine"].includes(n.name));

/** はじめから比べる対象にしていないもの。必ず知らせる */
export function notCompared({ kind, database }: Target, information: readonly Note[]): Message[] {
  if (kind !== "database" && kind !== "file") return [message("scope.model")];
  return [
    message("scope.database"),
    ...(hidesSilently(database, information) ? [message("scope.mysql")] : []),
  ];
}

/** 見えていないものがあるかもしれないときの説明 */
const PARTIAL = [message("partial.unsure"), message("partial.hidden"), message("partial.roles")] as const;
export const partialText: Text = paragraph(...PARTIAL);

/** 片側の値の全部。省略せず、カラムや SELECT 文は 1 行ずつに分ける。値がなければ undefined */
export function fullText(d: Difference, side: "mine" | "theirs"): Text | undefined {
  const value = d[side];
  if (value === undefined) return undefined;
  if (d.field === "sql") return (value as readonly string[]).join("\n");
  if (d.field === undefined && (d.object === "table" || d.object === "view"))
    return (value as Table | View).columns
      .map((c) => `${idName(c.name)} ${describeColumn(c)}`.trim())
      .join("\n");
  return valueText(d, value);
}

function toText(r: Report, markdown: boolean, language: Language): string {
  const t = translator(language);
  const code = painter(markdown);
  const lines: string[] = [];
  /** 値だけを、文字にしたあとで塗り分ける。訳の文は、値の中身に左右されない */
  const write = (text: Text | Code) =>
    t
      .parts(text)
      .map((p) => (typeof p === "string" ? p : code(p.code)))
      .join("");
  const title = (text: Message) => lines.push("", markdown ? `### ${write(text)}` : write(text));
  const item = (text: Text | Code, more = "") => lines.push(`${markdown ? "" : "  "}- ${write(text)}${more}`);
  const id = (text: string) => `${markdown ? " — id " : "  id="}${markdown ? code(text) : visible(text)}`;

  lines.push(
    write(message("report.compared", { mine: { code: r.mine.file }, theirs: describeTarget(r.theirs) })),
  );
  if (r.theirs.partial) lines.push("", ...PARTIAL.map(write));

  const differences = (key: "report.sure" | "report.review" | "report.unreadable", found: Difference[]) => {
    if (found.length === 0) return;
    title(message(key, { count: found.length }));
    for (const d of found) {
      const { place, what, body, why } = describeDifference(d, r);
      const line = message("report.item", { place: { code: place }, what, body });
      // 長い文は、1 行には出せない
      const hinted = d.field === "sql" ? message("report.withSqlHint", { item: line }) : line;
      item(sentences(hinted, ...why), id(d.id));
    }
  };
  const of = (certainty: Difference["certainty"]) => r.differences.filter((d) => d.certainty === certainty);
  if (r.result === "same") title(message("report.same"));
  differences("report.sure", of("sure"));
  if (r.renameCandidates.length > 0) {
    title(message("report.renames", { count: r.renameCandidates.length }));
    for (const c of r.renameCandidates) {
      const path = (name: string) => (c.table === undefined ? [name] : [c.table, name]).map(idName).join(".");
      const option = `--rename ${shellWord(`${path(c.mine)}=${path(c.theirs)}`)}`;
      const reasons = describeReasons(c).map((r) => t.say(r));
      item({ code: option }, ` (${t.list(reasons)})`);
    }
  }
  differences("report.review", of("review"));
  differences("report.unreadable", of("unreadable"));

  const skipped = r.notCompared.length;
  title(skipped === 0 ? message("report.nothingSkipped") : message("report.skipped", { count: skipped }));
  const fromDatabase = r.theirs.kind === "database" || r.theirs.kind === "file";
  if (skipped === 0 && fromDatabase && !hasTold(r.information)) item(message("report.noneFound"));
  for (const n of r.notCompared) {
    const { place, what, body, why } = describeNote(n, r);
    item(sentences(message("report.note", { what, place: { code: place }, body }), ...why), id(n.id));
  }
  for (const text of notCompared(r.theirs, r.information)) item(text);

  const extra: string[] = [];
  for (const n of r.information) {
    const { kind, name, detail } = noteText(n);
    extra.push(
      `${write(kind)}${name ? ` ${code(write(name))}` : ""}${detail ? `: ${code(write(detail))}` : ""}`,
    );
  }
  for (const [kind, count] of Object.entries(r.ignored))
    extra.push(write(message(`report.ignored.${kind as Ignored}`, { count })));
  if (r.moved > 0) extra.push(write(message("compare.moved", { count: r.moved })));
  const file = { code: r.reviewedFile };
  if (r.reviewed.length > 0)
    extra.push(write(message("report.reviewed", { count: r.reviewed.length, file })));
  if (r.unusedReviews.length > 0) {
    const ids = r.unusedReviews.map((code) => ({ code }));
    extra.push(write(message("report.unused", { count: ids.length, file, ids })));
  }
  if (extra.length > 0) {
    title(message("report.notices"));
    for (const e of extra) item(e);
  }
  return `${lines.map(safeLine).join("\n")}\n`;
}

/** そのまま貼り付けられるように、必要なら引用符で囲む */
export const shellWord = (text: string): string =>
  /^[\p{L}\p{N}_.=-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
