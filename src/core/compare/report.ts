// 比べた結果を、読む人のための文字と markdown、プログラムのための JSON にする。
// 1 件ごとの言葉は、画面の一覧でも使う。
import { dialectOf } from "../dialects/index.ts";
import { detailText, NOTE_NAMES, targetText } from "../dialects/note-text.ts";
import type { Column, Index, PrimaryKey, Relation, Table, View } from "../model.ts";
import { type Difference, idName, type Note, type ObjectKind } from "./diff.ts";
import { type Ignored, isHistory, type Report, type Target } from "./evaluate.ts";
import type { RenameCandidate, RenameReason } from "./renames.ts";
import { safeJson, safeLine, visible } from "./safe-text.ts";

export type Format = "text" | "json" | "markdown";

export function formatReport(report: Report, format: Format): string {
  return format === "json" ? toJson(report) : toText(report, format === "markdown");
}

/** 図にできないものの、人が読む文 */
export const noteText = (n: Note) => ({
  kind: NOTE_NAMES[n.code],
  name: targetText(n),
  detail: n.details.map(detailText).join("\n"),
});

function toJson(r: Report): string {
  const note = (n: Note) => ({ id: n.id, ...noteText(n), kind: n.code });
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

const OBJECTS: Record<ObjectKind, string> = {
  model: "モデル",
  domain: "型ドメイン",
  table: "テーブル",
  column: "カラム",
  primaryKey: "主キー",
  unique: "ユニーク制約",
  index: "インデックス",
  relation: "リレーション",
  view: "ビュー",
};
const FIELDS: Record<string, string> = {
  name: "名前",
  schema: "スキーマ",
  type: "型",
  notNull: "必須",
  default: "デフォルト",
  identity: "自動採番",
  description: "論理名とコメント",
  columnOrder: "カラムの順番",
  partitionBy: "パーティション",
  clusterBy: "クラスタリング",
  materialized: "マテリアライズドビュー",
  security: "参照するときの権限",
  checkOption: "CHECK OPTION",
  autoRefresh: "自動更新",
  refreshMinutes: "自動更新の間隔",
  stalenessMinutes: "許す古さ",
  nonIncremental: "増分にならない更新",
  noData: "中身を入れない指定",
  columns: "カラム",
  sql: "SELECT 文",
  childCardinality: "多重度",
};
export const fieldLabel = (field: string): string => FIELDS[field] ?? field;
export const objectLabel = (object: ObjectKind): string => OBJECTS[object];
const REASONS: Record<RenameReason, string> = {
  sameColumns: "同じカラムが多い",
  sameType: "型が同じ",
  samePosition: "位置が同じ",
  sameLogicalName: "論理名が同じ",
  similarName: "名前が近い",
};
export const IGNORED: Record<Ignored, string> = {
  definition: "定義",
  description: "論理名とコメント",
  order: "カラムの順番",
};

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

/** 地の文と、DB やファイルから来た値を分けたもの。値は、画面でも文字としてだけ出す */
export type Part = string | { code: string };

const list = (names: readonly string[]) => `(${names.map(idName).join(", ")})`;

/** 対象の中身を、1 行で書く。長いものや、書かなくてよいものは undefined */
function describe(object: ObjectKind, value: unknown): string | undefined {
  switch (object) {
    case "column": {
      const { domain, type, notNull, default: initial } = value as Column;
      return [domain ?? type, notNull ? "NOT NULL" : "", initial === undefined ? "" : `DEFAULT ${initial}`]
        .filter(Boolean)
        .join(" ");
    }
    case "table":
    case "view":
      return `${(value as Table | View).columns.length} カラム`;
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

function valueText(d: Difference, value: unknown): string | undefined {
  if (d.field === undefined) return value === undefined ? undefined : describe(d.object, value);
  if (value === undefined || value === false) return undefined;
  if (value === true) return "あり";
  if (Array.isArray(value)) return list(value.map((v) => (typeof v === "string" ? v : (v as Column).name)));
  return String(value);
}

const SIDES: Record<Target["kind"], [mine: string, theirs: string]> = {
  database: ["モデル", "DB"],
  file: ["モデル", "DB"],
  model: ["モデル", "相手"],
  opened: ["今", "前"],
  saved: ["今", "前"],
  disk: ["こちら", "ファイル"],
};
/** 両側の呼び方 */
export const sidesOf = ({ kind }: Pick<Target, "kind">) => SIDES[kind];

/** 相手の呼び方 */
export function describeTarget(theirs: Target): Part[] {
  const { label } = dialectOf(theirs);
  switch (theirs.kind) {
    case "database":
      return theirs.schema === undefined
        ? [`DB(${label})`]
        : [`DB(${label}、スキーマ `, { code: idName(theirs.schema) }, ")"];
    case "file":
      return [{ code: theirs.file ?? "" }, `(${label} の定義)`];
    case "model":
      return [{ code: theirs.file ?? "" }];
    case "opened":
      return ["開いたときの内容"];
    case "saved":
      return ["最後に保存したときの内容"];
    case "disk":
      return ["ほかで保存された内容"];
  }
}

export interface Description {
  /** テーブルやカラムの名前 */
  place: string;
  /** 何が違うか */
  what: string;
  body: Part[];
  /** 言い切れない理由や、比べられない理由 */
  why: Part[][];
}

export const placeOf = (table: string | undefined, name: string): string =>
  [table, name]
    .filter((n) => n !== undefined && n !== "")
    .map((n) => idName(n as string))
    .join(".") || "-";

const REVIEW_AGAIN = "確認したあとで、内容が変わりました";

export function describeDifference(d: Difference, r: Pick<Report, "theirs" | "changed">): Description {
  const [mine, theirs] = sidesOf(r.theirs);
  const history = isHistory(r.theirs);
  // 英字の後ろには空白を入れる
  const at = `${theirs}${theirs === "DB" ? " " : ""}`;
  const whole = (text: string, value: unknown): Part[] => {
    const found = valueText({ ...d, field: undefined }, value);
    return found === undefined ? [text] : [`${text} `, { code: found }];
  };
  const one = (value: unknown): Part => {
    const found = valueText(d, value);
    return found === undefined ? "なし" : { code: found };
  };
  const body = (): Part[] => {
    if (d.op === "add") return whole(history ? "削除しました" : `${at}だけにある`, d.theirs);
    if (d.op === "remove") {
      if (d.certainty === "unreadable") return [`${at}で見つかりません`];
      return whole(history ? "追加しました" : `${mine}だけにある`, d.mine);
    }
    if (d.op === "rename") {
      const [a, b] = [{ code: String(d.mine) }, { code: String(d.theirs) }];
      // 前の内容のほかは、どちらが新しいか分からないので、変えた向きを書かない
      return history
        ? ["名前を ", b, " から ", a, " に変えました"]
        : [`名前が違います: ${mine} `, a, `、${theirs} `, b];
    }
    if (d.field === "sql") return [history ? "文を変えました" : `${at}の文と一致しません`];
    const [a, b] = [one(d.mine), one(d.theirs)];
    return history ? [`${theirs} `, b, `、${mine} `, a] : [`${mine} `, a, `、${theirs} `, b];
  };
  const why: Part[][] = [];
  if (d.likelySame) why.push(["書き方だけの違いに見えますが、確かではありません"]);
  if (d.because) {
    const { kind, name, detail } = noteText(d.because);
    why.push([`理由: ${kind} `, { code: detail || name }]);
  }
  if (d.hidden) why.push(["権限が足りず、見えていないだけかもしれません"]);
  if (r.changed.has(d.id)) why.push([REVIEW_AGAIN]);
  const field = d.field && d.op !== "rename" ? fieldLabel(d.field) : undefined;
  return {
    place: placeOf(d.table, d.name),
    // 主キーの場所はテーブルの名前で示すので、「名前」だけでは、テーブルの名前の違いに見える
    what: field === undefined ? OBJECTS[d.object] : d.object === "primaryKey" ? `主キーの${field}` : field,
    body: body(),
    why,
  };
}

export function describeNote(n: Note, r: Pick<Report, "changed">): Description {
  const { kind, name, detail } = noteText(n);
  return {
    place: name,
    what: kind,
    body: [detail === "" ? "名前だけが分かります。中身が変わっても気づけません" : { code: detail }],
    why: r.changed.has(n.id) ? [[REVIEW_AGAIN]] : [],
  };
}

/** 改名とみなす根拠。点数ではなく、言葉で出す */
export const describeReasons = (c: RenameCandidate): string => c.reasons.map((r) => REASONS[r]).join("、");

/** はじめから比べる対象にしていないもの。必ず知らせる */
export function notCompared({ kind, database }: Target): string[] {
  if (kind !== "database" && kind !== "file")
    return ["所有者と権限、データ、図にできない定義は、モデルに含まれません"];
  return [
    "所有者と権限、データは、比べる対象ではありません",
    ...(database === "mysql" || database === "mariadb"
      ? ["トリガー、関数、イベントは、利用者に権限がないと、ここにも出ません"]
      : []),
  ];
}

/** 見えていないものがあるかもしれないときの説明 */
export const PARTIAL = [
  "DB の利用者に、データベース全体の SELECT か REFERENCES の権限があることを確かめられませんでした。",
  "見えていないものがあるかもしれないので、「モデルだけにある」とは言い切りません。",
  "ロールで得た権限は確かめられません。利用者に直接付けてください。",
];

/** 片側の値の全部。省略せず、カラムや SELECT 文は 1 行ずつに分ける。値がなければ undefined */
export function fullText(d: Difference, side: "mine" | "theirs"): string | undefined {
  const value = d[side];
  if (value === undefined) return undefined;
  if (d.field === "sql") return (value as readonly string[]).join("\n");
  if (d.field === undefined && (d.object === "table" || d.object === "view"))
    return (value as Table | View).columns
      .map((c) => `${idName(c.name)} ${describe("column", c) ?? ""}`.trim())
      .join("\n");
  return valueText(d, value);
}

function toText(r: Report, markdown: boolean): string {
  const code = painter(markdown);
  const lines: string[] = [];
  const title = (text: string) => lines.push("", markdown ? `### ${text}` : text);
  const item = (text: string) => lines.push(`${markdown ? "" : "  "}- ${text}`);
  const write = (parts: readonly Part[]) =>
    parts.map((p) => (typeof p === "string" ? p : code(p.code))).join("");
  const id = (text: string) => `${markdown ? " — id " : "  id="}${markdown ? code(text) : visible(text)}`;

  lines.push(write([{ code: r.mine.file }, " と ", ...describeTarget(r.theirs), " を比べました"]));
  if (r.theirs.partial) {
    lines.push("", ...PARTIAL);
  }

  const differences = (heading: string, found: Difference[]) => {
    if (found.length === 0) return;
    title(`${heading} ${found.length} 件`);
    for (const d of found) {
      const { place, what, body, why } = describeDifference(d, r);
      // 長い文は、1 行には出せない
      const hint = d.field === "sql" ? "(両方の文は --format json で見られます)" : "";
      const reasons = why.map((w) => `。${write(w)}`).join("");
      item(`${code(place)} ${what}: ${write(body)}${hint}${reasons}${id(d.id)}`);
    }
  };
  const of = (certainty: Difference["certainty"]) => r.differences.filter((d) => d.certainty === certainty);
  if (r.result === "same") title("違いはありません");
  differences("違い", of("sure"));
  if (r.renameCandidates.length > 0) {
    title(`改名かもしれない ${r.renameCandidates.length} 件(改名なら、示した指定を付けてください)`);
    for (const c of r.renameCandidates) {
      const path = (name: string) => (c.table === undefined ? [name] : [c.table, name]).map(idName).join(".");
      const reasons = describeReasons(c);
      item(`${code(`--rename ${shellWord(`${path(c.mine)}=${path(c.theirs)}`)}`)} (${reasons})`);
    }
  }
  differences("要確認(同じとも違うとも言い切れない)", of("review"));
  differences("比べられないもの", of("unreadable"));

  title(`比べていないもの${r.notCompared.length === 0 ? "" : ` ${r.notCompared.length} 件`}`);
  const fromDatabase = r.theirs.kind === "database" || r.theirs.kind === "file";
  if (r.notCompared.length === 0 && fromDatabase) item("図にできない定義は、見つかりませんでした");
  for (const n of r.notCompared) {
    const { place, what, body, why } = describeNote(n, r);
    item(`${what} ${code(place)}: ${[body, ...why].map(write).join("。")}${id(n.id)}`);
  }
  for (const text of notCompared(r.theirs)) item(text);

  const extra: string[] = [];
  for (const n of r.information) {
    const { kind, name, detail } = noteText(n);
    extra.push(`${kind}${name ? ` ${code(name)}` : ""}${detail ? `: ${code(detail)}` : ""}`);
  }
  for (const [kind, count] of Object.entries(r.ignored)) {
    extra.push(`${IGNORED[kind as Ignored]}の違い ${count} 件は、見ないことにして除きました`);
  }
  if (r.moved > 0) extra.push(`図の位置だけが違うものが ${r.moved} 件あります(違いには数えません)`);
  if (r.reviewed.length > 0)
    extra.push(`確認済みの ${r.reviewed.length} 件を除きました(${code(r.reviewedFile)})`);
  if (r.unusedReviews.length > 0) {
    extra.push(
      `使っていない記録 ${r.unusedReviews.length} 件(要らなければ ${code(r.reviewedFile)} から消してください): ${r.unusedReviews.map(code).join("、")}`,
    );
  }
  if (extra.length > 0) {
    title("お知らせ");
    for (const e of extra) item(e);
  }
  return `${lines.map(safeLine).join("\n")}\n`;
}

/** そのまま貼り付けられるように、必要なら引用符で囲む */
export const shellWord = (text: string): string =>
  /^[\p{L}\p{N}_.=-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
