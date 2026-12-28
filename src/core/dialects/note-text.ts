// 取り込みの一覧に出す種類と説明の、人が読む文。
// 文を直しても、確認済みの記録の指紋は変わらない(compare/fingerprint-text.ts)。
import { translator } from "../../i18n/message.ts";
import { NAME_PROBLEMS } from "../model.ts";
import type { Skipped } from "./dialect.ts";
import { type DetailTexts, detailWriter, type NoteCode } from "./notes.ts";

export const NOTE_NAMES: Record<NoteCode, string> = {
  check: "CHECK 制約",
  databaseVersion: "DB の版",
  domain: "DOMAIN",
  wal: "WAL",
  other: "その他のオブジェクト",
  event: "イベント",
  index: "インデックス",
  indexOption: "インデックスの指定",
  columnOption: "カラムの指定",
  viewColumns: "カラムを読めなかったビュー",
  sequence: "シーケンス",
  snapshot: "スナップショット",
  table: "テーブル",
  notTable: "テーブルでないもの",
  tableOption: "テーブルの指定",
  default: "デフォルト",
  viewDatabaseName: "データベース名の残るビュー",
  trigger: "トリガー",
  partition: "パーティション",
  partitioning: "パーティションの定義",
  view: "ビュー",
  definer: "ビューの作成者",
  viewOption: "ビューの指定",
  viewError: "ビューの誤り",
  materializedView: "マテリアライズドビュー",
  materializedViewOption: "マテリアライズドビューの指定",
  rule: "ルール",
  temporaryView: "一時的なビュー",
  primaryKey: "主キー",
  primaryKeyOption: "主キーの指定",
  virtualTable: "仮想テーブル",
  nestedDefault: "入れ子のカラムのデフォルト値",
  nestedDescription: "入れ子のカラムの説明",
  otherDataset: "別のデータセット",
  constraint: "制約",
  constraintOption: "制約の指定",
  constraintTrigger: "制約トリガー",
  legacyView: "古い SQL のビュー",
  foreignKey: "外部キー",
  foreignKeyAction: "外部キーの動作",
  externalTable: "外部テーブル",
  viewDefinition: "定義を読めなかったビュー",
  statement: "実行できなかった文",
  statistics: "拡張統計情報",
  exclusion: "排他制約",
  identityOption: "採番の指定",
  period: "期間(PERIOD)",
  collation: "照合順序",
  type: "独自の型",
  generated: "生成列の式",
  inheritance: "継承",
  policy: "行レベルセキュリティのポリシー",
  routine: "関数・プロシージャ",
};

const withDefinition = (reason: string, definition: string | undefined): string =>
  definition === undefined ? reason : `${reason}: ${definition}`;

const TEXTS: DetailTexts = {
  badName: ({ problem }) =>
    `名前を扱えません${problem ? `(${translator("ja").say(NAME_PROBLEMS[problem])})` : ""}`,
  badType: ({ column }) => `カラム ${column} の型を扱えません`,
  parentMissing: ({ parent }) => `参照先の ${parent} が、取り込みの対象にありません`,
  parentColumnMissing: ({ parent }) => `参照先のカラムが ${parent} にありません`,
  hiddenColumn: () => "権限がなく、見えないカラムがあります",
  unreadableActions: () =>
    "ON DELETE と ON UPDATE を、権限が足りずに読めませんでした。REFERENCES の権限があれば読めます",
  expressionIndex: ({ definition }) => withDefinition("式インデックス", definition),
  partialIndex: ({ definition }) => withDefinition("部分インデックス", definition),
  operatorClass: ({ definition }) => withDefinition("演算子クラスの指定", definition),
  indexMethod: ({ method, definition }) => withDefinition(`${method} インデックス`, definition),
  badIndexName: ({ definition }) => withDefinition("名前を扱えません", definition),
  prefixIndex: () => "カラムの先頭だけのインデックス",
  plainTable: () => "普通のテーブルとして取り込みました",
  onlyParentTable: () => "親のテーブルだけを取り込みます",
  inheritedColumns: () => "親から受け継ぐカラムも、このテーブルのものとして取り込みました",
  rowSecurity: () => "行レベルセキュリティ",
  storageOption: () => "表領域または格納パラメーター",
  collationDropped: () => "COLLATE の指定は取り込みません",
  identitySettings: () => "開始値、増分などの指定は取り込みません",
  domainExpanded: ({ lost }) =>
    `${lost.length > 0 ? `${lost.join("、")} は取り込みません。` : ""}型ドメインとして取り込み、DDL では元の型に展開します`,
  periodOption: () => "期間の指定(WITHOUT OVERLAPS / PERIOD)",
  deleteColumns: () => "ON DELETE の対象カラムの指定",
  constraintComment: () => "制約のコメント",
  invalidIndex: () => "無効な状態(INVALID)",
  indexComment: () => "インデックスのコメント",
  usesSequence: ({ expression }) => `シーケンスを使うので、取り込みません(${expression})`,
  unreadableBytes: ({ expression }) => `バイト列の値を正しく読めないので、取り込みません(${expression})`,
  nullablePrimaryKey: () => "NULL を許していますが、DDL では NOT NULL を付けます",
  untypedColumn: () => "型がないので、同じ扱いになる blob にしました",
  columnsUnknown: () => "元のテーブルかカラムが、なくなっているかもしれません",
  columnsOnly: () => "カラムだけを取り込みました",
  columnsOnlyGrant: ({ view }) =>
    `カラムだけを取り込みました。GRANT SELECT, SHOW VIEW ON ${view} の権限があれば読めます`,
  columnsOnlyLegacy: () => "カラムだけを取り込みました。SELECT 文は GoogleSQL で書き直してください",
  databaseAlias: ({ database }) =>
    `SELECT 文の中に ${database} という別名があり、区別できないので、データベース名を外していません`,
  definerDropped: ({ views }) =>
    `DEFINER は取り込みません。DDL を流した人が作成者になります(ビュー ${views} 件)`,
  exportAgain: () => "新しい問い合わせで書き出すと、ビューも取り込めます",
  viewFunctions: () => "ビューの中の関数の定義",
  tablespace: () => "表領域",
  accessMethod: ({ method }) => `アクセスメソッド ${method}`,
  columnStorage: () => "カラムの統計か格納の指定",
  friendlyName: ({ value }) => `わかりやすい名前(${value})`,
  labels: ({ value }) => `ラベル(${value})`,
  expiration: ({ value }) => `有効期限(${value})`,
  partitionExpiration: ({ value }) => `パーティションの有効期限(${value})`,
  partitionFilter: ({ value }) => `パーティションでの絞り込みの必須(${value})`,
  collationSetting: ({ value }) => `照合順序(${value})`,
  roundingMode: ({ value }) => `丸め方(${value})`,
  encryptionKey: ({ value }) => `暗号化の鍵(${value})`,
  accessControl: () => "アクセスの制限",
  onlyDataset: ({ dataset }) => `${dataset} だけを取り込みました`,
  untestedVersion: ({ product, version, withoutPeriods }) =>
    `${product} ${version} では、動作を確かめていません。取り込んだ内容を確認してください${withoutPeriods ? "。この版では、期間(PERIOD)と WITHOUT OVERLAPS の指定を読めません" : ""}`,
  notDefinition: () => "定義を作るだけの文ではないので、実行しません",
  unappliedChanges: () =>
    "この DB は WAL 形式です。名前が -wal で終わるファイルが同じ場所にあれば、まだ反映されていない変更が入っているので、一緒に選んで取り込み直してください",
};
export const detailText = detailWriter(TEXTS);

/** 対象の名前。DB の中の名前がないものには、説明を出す */
export const targetText = ({ code, name }: Pick<Skipped, "code" | "name">): string =>
  code === "wal" ? "反映前の変更" : name;
