/** 図の上で選んでいるもの。テーブルとビュー(複数可)か、リレーション 1 本 */
export interface Selection {
  /** テーブルとビューの名前 */
  tables: readonly string[];
  /** relationKey の値 */
  relation: string | undefined;
}

export const NOTHING: Selection = { tables: [], relation: undefined };
