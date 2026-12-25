/** 図の上で選んでいるもの。テーブル(複数可)か、リレーション 1 本 */
export interface Selection {
  tables: readonly string[];
  /** relationKey の値 */
  relation: string | undefined;
}

export const NOTHING: Selection = { tables: [], relation: undefined };
