// 変更用の SQL を作るために、DB から読む事実。モデルにも、取り込みの知らせにも出ないものを含む。

/** カラムを使っているもの。型を変えると、失敗するか、定義が変わる */
export interface Use {
  table: string;
  /** undefined は、どのカラムを使うかが分からないもの */
  column?: string;
  kind: UseKind;
  name: string;
}

export type UseKind =
  | "ビュー"
  | "ルール"
  | "トリガー"
  | "行レベルセキュリティのポリシー"
  | "生成列"
  | "CHECK 制約"
  | "排他制約"
  | "外部キー"
  | "インデックス"
  | "拡張統計情報"
  | "関数"
  | "パブリケーション"
  | "ほかの定義";

export interface Facts {
  /** スキーマの中で使われている名前。テーブル、ビュー、インデックス、シーケンス、型 */
  names: ReadonlySet<string>;
  /** ほかのテーブルと結び付いたテーブルと、その理由 */
  linked: ReadonlyMap<string, string>;
  /** レプリケーションで行を見分けるのに、インデックスを使うテーブル */
  replicaIndex: ReadonlySet<string>;
  /** 外部キーから参照できない、延期できるキーなどの名前。テーブルごと */
  unusableKeys: ReadonlyMap<string, ReadonlySet<string>>;
  /** 普通のテーブルからは参照できない、UNLOGGED のテーブル */
  unlogged: ReadonlySet<string>;
  /** 違う文字を同じとみなす照合順序のカラム。テーブルごと。参照する側と照合順序が違うと、新しい版は断る */
  looseCollations: ReadonlyMap<string, ReadonlySet<string>>;
  uses: readonly Use[];
  /** serial のカラムの採番。SQL にそのまま書ける、スキーマつきの名前 */
  sequences: readonly { table: string; column: string; sequence: string }[];
}
