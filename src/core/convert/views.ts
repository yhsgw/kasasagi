// ビューを、別の DB のモデルに移す。SELECT 文は変換せずにそのまま写し、確認が必要なこととして示す。
import { dialectOf } from "../dialects/index.ts";
import { MATERIALIZED_ONLY, type Model, type View, type ViewColumn } from "../model.ts";
import type { Note } from "./index.ts";

const SECURITY = "使う人の権限で読む指定";
const CHECK = "更新の検査(WITH CHECK OPTION)";

/** マテリアライズドビューの指定。PostgreSQL と BigQuery で共通のものはない */
const LABELS: Record<Exclude<(typeof MATERIALIZED_ONLY)[number], "indexes">, string> = {
  noData: "中身を入れずに作る指定(WITH NO DATA)",
  partitionBy: "パーティション",
  clusterBy: "クラスタリング",
  autoRefresh: "自動更新をしない指定",
  refreshMinutes: "更新の間隔",
  stalenessMinutes: "許す古さ(max_staleness)",
  nonIncremental: "差分だけでは更新できない SELECT 文を許す指定",
};

/** convertType は、型を変換先の書き方にする。当たるものがなければ undefined を返す */
export function convertViews(
  source: Model,
  to: Model["database"],
  note: Note,
  convertType: (type: string) => string | undefined,
): View[] {
  const { label, views: traits } = dialectOf({ database: to });
  return source.views.map((v): View => {
    note("check", v.name, `SELECT 文は変換していません。${label} の書き方に直してください`);
    const next: View = {
      name: v.name,
      ...(v.logicalName === undefined ? {} : { logicalName: v.logicalName }),
      ...(v.comment === undefined ? {} : { comment: v.comment }),
      sql: v.sql,
      columns: v.columns.map((c) => convertColumn(c, convertType)),
    };
    if (v.security) {
      if (traits.security) next.security = v.security;
      else note("dropped", v.name, SECURITY);
    }
    if (v.checkOption) {
      if (traits.checkOption) next.checkOption = v.checkOption;
      else note("dropped", v.name, CHECK);
    }
    if (!v.materialized) return next;
    if (traits.materialized) next.materialized = true;
    else {
      note(
        "check",
        v.name,
        "マテリアライズドビューを、普通のビューに変えました。結果を保存しないので、読むたびに計算します",
      );
    }
    for (const i of v.indexes ?? []) note("dropped", `${v.name}.${i.name}`, "インデックス");
    for (const field of MATERIALIZED_ONLY) {
      if (field !== "indexes" && v[field] !== undefined) note("dropped", v.name, LABELS[field]);
    }
    return next;
  });
}

/** 型は表示だけに使うので、当たるものがなければ省く */
function convertColumn(
  { type, ...rest }: ViewColumn,
  convertType: (type: string) => string | undefined,
): ViewColumn {
  const next = type === undefined ? undefined : convertType(type);
  return { ...rest, ...(next === undefined ? {} : { type: next }) };
}
