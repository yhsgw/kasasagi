// DB の種類ごとに差し替える部品の形。画面とサーバーは、この形だけを通して使う。
import type { Message, Text } from "../../i18n/message.ts";
import type { FoundIssue } from "../issue.ts";
import type { Column, Identity, Model, ReferentialAction, Relation, Table } from "../model.ts";
import type { QuerySyntax } from "../sql/query.ts";
import type { Detail, NoteCode } from "./notes.ts";

/** 取り込めなかったもの、または一部の指定が落ちたもの */
export interface Skipped {
  code: NoteCode;
  /** 対象の名前。DB の中の名前がないものでは空 */
  name: string;
  detail: Detail;
  /** 付いているテーブルかビュー。ないものと、それ自身を取り込めなかったものでは省く */
  table?: string;
}

/** 画面で入力する接続先。空の項目は、環境変数などから補う */
export interface ConnectionForm {
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  tls: "" | "off" | "encrypt" | "verify";
}

/** 既存の DB からの取り込みで、画面に出すもの */
export interface Importing {
  /** DB に直接つなぐとき */
  connection?: {
    /** 空欄の項目を何で補うか */
    fallback: Message;
    /** 項目、見出し、空欄のときの値の説明 */
    fields: readonly (readonly [keyof ConnectionForm, Message, Text])[];
    tls: readonly (readonly [ConnectionForm["tls"], Message])[];
    /** 読むスキーマを入力するか */
    schema: boolean;
  };
  /** 利用者が DB から書き出したファイルを読むとき */
  file?: {
    hint: Message;
    multiple: boolean;
    /** 利用者が流す問い合わせ */
    query?: string;
    /** 書き出すコマンドの例。1 行ずつ */
    command: readonly Text[];
  };
}

export interface Storage {
  /** clusterBy に並べられるカラムの数 */
  maxCluster: number;
  /** partitionBy の式の案 */
  examples(model: Model, table: Table): string[];
  /** partitionBy の式の誤り */
  problem(expression: string): Message | undefined;
  /** partitionBy の式で使っているカラム */
  columnOf(expression: string): string | undefined;
  /** partitionBy の式で使うカラムを、別の名前にする */
  withColumn(expression: string, name: string): string;
}

/** ビューの決まり */
export interface ViewTraits {
  /** SELECT 文の読み方 */
  syntax: QuerySyntax;
  /**
   * SELECT 文の中のテーブル名と、モデルの名前の比べ方。
   * fold は、引用符がなければ小文字にそろえてから、同じかを調べる
   */
  names: "fold" | "insensitive" | "exact";
  /** DB が、SELECT 文を書いたままの形では持たないか */
  rewrites?: boolean;
  /** 呼び出した人の権限で動くビューを作れるか */
  security?: boolean;
  /** WITH CHECK OPTION を付けられるか */
  checkOption?: boolean;
  /** マテリアライズドビューを作れる DB なら、その指定の種類 */
  materialized?: "postgresql" | "bigquery";
}

export interface Dialect {
  /** 画面に出す名前 */
  label: string;
  /** 本物の DB で確かめていないので、選ぶときに「試験的」と示すか */
  experimental?: boolean;
  /** 型の入力の候補。これ以外の型も、直接書ける */
  types: readonly string[];
  /** 型を省いて作ったカラムの型 */
  defaultType: string;
  /** 型ドメインの型の例 */
  domainExample: string;
  /** 新しいテーブルに、はじめから付ける主キーのカラム */
  keyColumn: Omit<Column, "name">;
  /** 自動採番の選択肢と、その説明 */
  identities: readonly [Identity, Text][];
  /** 外部キーで選べる動作。空なら、欄を出さない */
  onDelete: readonly ReferentialAction[];
  onUpdate: readonly ReferentialAction[];
  /** モデルの schema が指すもの。スキーマに当たるものがない DB では省く */
  schema?: {
    label: Message;
    /** 補足を除いた呼び方 */
    noun: Message;
    description: Message;
    required: boolean;
  };
  /** DDL の画面に、いつも出す注意 */
  ddlNote?: Message;
  importing: Importing;
  /** インデックスとユニーク制約の名前が、重複できない範囲 */
  indexScope: "schema" | "table";
  /** ユニーク制約とインデックスがないか */
  noIndexes?: boolean;
  /** データの分け方と並べ方(partitionBy と clusterBy)を持つ DB */
  storage?: Storage;
  views: ViewTraits;
  generateDdl(model: Model): string;
  /** 設計の誤りを、DDL を流す前に見つける */
  findIssues(model: Model): FoundIssue[];
  /** 参照先のキーとカラムの並びが違うので、外部キーを作れないか。並びを問わない DB では省く */
  isOutOfOrder?(model: Model, relation: Relation): boolean;
  /** 型の書き方として受け付けられないときに理由を返す */
  typeProblem(type: string): Message | undefined;
  /** DDL が失敗する型の誤り */
  typeError(type: string): Message | undefined;
  /** 外部キーで参照する側のカラムの型。自動採番の指定を含む型は、元の整数型にする */
  referenceType(type: string): string;
}
