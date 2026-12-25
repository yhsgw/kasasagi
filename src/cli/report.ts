// 比べた結果を、読む人のための文字と markdown、プログラムのための JSON にする。
import { type Difference, idName, type Note, type ObjectKind } from "../core/compare/diff.ts";
import type { RenameCandidate, RenameReason } from "../core/compare/renames.ts";
import { dialectOf } from "../core/dialects/index.ts";
import type { Column, Database, Index, PrimaryKey, Relation, Table, View } from "../core/model.ts";
import { safeJson, safeLine, visible } from "./safe-text.ts";

export type Format = "text" | "json" | "markdown";
export type Ignored = "description" | "order";

export interface Report {
  result: "same" | "different" | "review";
  mine: { file: string };
  theirs: {
    kind: "database" | "file" | "model";
    database: Database;
    schema?: string;
    file?: string;
    /** 権限が足りず、見えていないものがあるかもしれない */
    partial?: true;
  };
  /** 確認済みのものと、見ないことにしたものを除いた違い */
  differences: Difference[];
  renameCandidates: RenameCandidate[];
  notCompared: Note[];
  /** 版の注意など、確認を求めない知らせ */
  information: Note[];
  reviewed: number;
  /** 確認したあとで内容が変わったものの id */
  changed: ReadonlySet<string>;
  /** 当てはまる違いのない記録の id */
  unusedReviews: string[];
  ignored: Partial<Record<Ignored, number>>;
  moved: number;
  reviewedFile: string;
}

export function formatReport(report: Report, format: Format): string {
  return format === "json" ? toJson(report) : toText(report, format === "markdown");
}

function toJson(r: Report): string {
  const note = ({ id, code, name, detail }: Note) => ({ id, kind: code, name, detail });
  return safeJson({
    outputVersion: 1,
    result: r.result,
    mine: r.mine,
    theirs: r.theirs,
    differences: r.differences.map((d) => ({ ...d, ...(d.because ? { because: note(d.because) } : {}) })),
    renameCandidates: r.renameCandidates,
    notCompared: r.notCompared.map(note),
    information: r.information.map(note),
    reviewed: r.reviewed,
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
const REASONS: Record<RenameReason, string> = {
  sameColumns: "同じカラムが多い",
  sameType: "型が同じ",
  samePosition: "位置が同じ",
  sameLogicalName: "論理名が同じ",
  similarName: "名前が近い",
};
export const IGNORED: Record<Ignored, string> = {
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

function toText(r: Report, markdown: boolean): string {
  const code = painter(markdown);
  const lines: string[] = [];
  const title = (text: string) => lines.push("", markdown ? `### ${text}` : text);
  const item = (text: string) => lines.push(`${markdown ? "" : "  "}- ${text}`);
  const other = r.theirs.kind === "model" ? "相手" : "DB";
  // 英字の後ろには空白を入れる
  const at = `${other}${other === "DB" ? " " : ""}`;
  const place = (table: string | undefined, name: string) =>
    code(
      [table, name]
        .filter((n) => n !== undefined && n !== "")
        .map((n) => idName(n as string))
        .join(".") || "-",
    );
  const id = (text: string) => `${markdown ? " — id " : "  id="}${markdown ? code(text) : visible(text)}`;

  const { label } = dialectOf(r.theirs);
  const schema = r.theirs.schema === undefined ? "" : `、スキーマ ${code(idName(r.theirs.schema))}`;
  const target =
    r.theirs.kind === "database"
      ? `DB(${label}${schema})`
      : `${code(r.theirs.file ?? "")}${r.theirs.kind === "file" ? `(${label} の定義)` : ""}`;
  lines.push(`${code(r.mine.file)} と ${target} を比べました`);
  if (r.theirs.partial) {
    lines.push(
      "",
      "DB の利用者に、データベース全体の SELECT か REFERENCES の権限があることを確かめられませんでした。",
      "見えていないものがあるかもしれないので、「モデルだけにある」とは言い切りません。",
      "ロールで得た権限は確かめられません。利用者に直接付けてください。",
    );
  }

  const describeDifference = (d: Difference): string => {
    const head = `${place(d.table, d.name)} ${d.field && d.op !== "rename" ? (FIELDS[d.field] ?? d.field) : OBJECTS[d.object]}`;
    const only = (where: string, value: unknown) => {
      const text = valueText({ ...d, field: undefined }, value);
      return `${where}だけにある${text === undefined ? "" : ` ${code(text)}`}`;
    };
    let body: string;
    if (d.op === "add") body = only(at, d.theirs);
    else if (d.op === "remove") {
      body = d.certainty === "unreadable" ? `${at}で見つかりません` : only("モデル", d.mine);
    } else if (d.op === "rename")
      body = `名前が ${code(String(d.mine))} から ${code(String(d.theirs))} に変わっています`;
    else if (d.field === "sql") body = `${at}の文と一致しません(両方の文は --format json で見られます)`;
    else {
      const [mine, theirs] = [valueText(d, d.mine), valueText(d, d.theirs)].map((v) =>
        v === undefined ? "なし" : code(v),
      );
      body = `モデル ${mine}、${other} ${theirs}`;
    }
    const why = [
      d.likelySame ? "書き方だけの違いに見えますが、確かではありません" : "",
      d.because ? `理由: ${d.because.kind} ${code(d.because.detail || d.because.name)}` : "",
      d.hidden ? "権限が足りず、見えていないだけかもしれません" : "",
      r.changed.has(d.id) ? "確認したあとで、内容が変わりました" : "",
    ].filter(Boolean);
    return `${head}: ${body}${why.length > 0 ? `。${why.join("。")}` : ""}${id(d.id)}`;
  };
  const differences = (heading: string, found: Difference[]) => {
    if (found.length === 0) return;
    title(`${heading} ${found.length} 件`);
    for (const d of found) item(describeDifference(d));
  };
  const of = (certainty: Difference["certainty"]) => r.differences.filter((d) => d.certainty === certainty);
  if (r.result === "same") title("違いはありません");
  differences("違い", of("sure"));
  if (r.renameCandidates.length > 0) {
    title(`改名かもしれない ${r.renameCandidates.length} 件(改名なら、示した指定を付けてください)`);
    for (const c of r.renameCandidates) {
      const path = (name: string) => (c.table === undefined ? [name] : [c.table, name]).map(idName).join(".");
      const reasons = c.reasons.map((reason) => REASONS[reason]).join("、");
      item(`${code(`--rename ${shellWord(`${path(c.mine)}=${path(c.theirs)}`)}`)} (${reasons})`);
    }
  }
  differences("要確認(同じとも違うとも言い切れない)", of("review"));
  differences("比べられないもの", of("unreadable"));

  title(`比べていないもの${r.notCompared.length === 0 ? "" : ` ${r.notCompared.length} 件`}`);
  if (r.notCompared.length === 0 && r.theirs.kind !== "model")
    item("図にできない定義は、見つかりませんでした");
  for (const n of r.notCompared) {
    const detail = [
      n.detail === "" ? "名前だけが分かります。中身が変わっても気づけません" : code(n.detail),
      r.changed.has(n.id) ? "確認したあとで、内容が変わりました" : "",
    ].filter(Boolean);
    item(`${n.kind} ${code(n.name)}${detail.length > 0 ? `: ${detail.join("。")}` : ""}${id(n.id)}`);
  }
  if (r.theirs.kind !== "model") {
    item("所有者と権限、データは、比べる対象ではありません");
    if (r.theirs.database === "mysql" || r.theirs.database === "mariadb") {
      item("トリガー、関数、イベントは、利用者に権限がないと、ここにも出ません");
    }
  } else item("所有者と権限、データ、図にできない定義は、モデルに含まれません");

  const extra: string[] = [];
  for (const n of r.information)
    extra.push(`${n.kind}${n.name ? ` ${code(n.name)}` : ""}${n.detail ? `: ${code(n.detail)}` : ""}`);
  for (const [kind, count] of Object.entries(r.ignored)) {
    extra.push(`--ignore により、${IGNORED[kind as Ignored]}の違い ${count} 件を除きました`);
  }
  if (r.moved > 0) extra.push(`図の位置だけが違うものが ${r.moved} 件あります(違いには数えません)`);
  if (r.reviewed > 0) extra.push(`確認済みの ${r.reviewed} 件を除きました(${code(r.reviewedFile)})`);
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
const shellWord = (text: string): string =>
  /^[\p{L}\p{N}_.=-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
