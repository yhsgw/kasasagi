// DB の種類ごとに差し替える部品の形。画面とサーバーは、この形だけを通して使う。
import type { Column, Model, ReferentialAction } from "../model.ts";

export interface DesignIssue {
  /** error は DDL が失敗するもの、warning は通るが確認したほうがよいもの */
  severity: "error" | "warning";
  message: string;
  table?: string;
  /** relationKey の値 */
  relation?: string;
}

/** 取り込めなかったもの、または一部の指定が落ちたもの */
export interface Skipped {
  kind: string;
  name: string;
  detail: string;
}

export interface Dialect {
  /** 画面に出す名前 */
  label: string;
  /** 型の入力の候補。これ以外の型も、直接書ける */
  types: readonly string[];
  /** 型を省いて作ったカラムの型 */
  defaultType: string;
  /** 新しいテーブルに、はじめから付ける主キーのカラム */
  keyColumn: Omit<Column, "name">;
  /** 自動採番の選択肢と、その説明 */
  identities: readonly [NonNullable<Column["identity"]>, string][];
  /** 外部キーで選べる動作 */
  onDelete: readonly ReferentialAction[];
  onUpdate: readonly ReferentialAction[];
  /** モデルの schema が指すものの呼び方 */
  schemaLabel: string;
  generateDdl(model: Model): string;
  /** 設計の誤りを、DDL を流す前に見つける */
  checkDesign(model: Model): DesignIssue[];
  /** DDL が失敗する型の誤り */
  typeError(type: string): string | undefined;
  /** 外部キーで参照する側のカラムの型。自動採番の指定を含む型は、元の整数型にする */
  referenceType(type: string): string;
}
