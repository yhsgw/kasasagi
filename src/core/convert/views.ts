// ビューを、別の DB のモデルに移す。SELECT 文は変換せずにそのまま写し、確認が必要なこととして示す。
import { type Message, message } from "../../i18n/message.ts";
import { dialectOf } from "../dialects/index.ts";
import { MATERIALIZED_ONLY, type Model, type View, type ViewColumn } from "../model.ts";
import type { Note } from "./index.ts";

/** マテリアライズドビューの指定。PostgreSQL と BigQuery で共通のものはない */
const LABELS: Record<Exclude<(typeof MATERIALIZED_ONLY)[number], "indexes">, Message> = {
  noData: message("conversion.view.noData"),
  partitionBy: message("term.partitioning"),
  clusterBy: message("term.clustering"),
  autoRefresh: message("conversion.view.autoRefresh"),
  refreshMinutes: message("conversion.view.refreshMinutes"),
  stalenessMinutes: message("conversion.view.stalenessMinutes"),
  nonIncremental: message("conversion.view.nonIncremental"),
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
    note("check", v.name, message("conversion.selectLeft", { database: label }));
    const next: View = {
      name: v.name,
      ...(v.logicalName === undefined ? {} : { logicalName: v.logicalName }),
      ...(v.comment === undefined ? {} : { comment: v.comment }),
      sql: v.sql,
      columns: v.columns.map((c) => convertColumn(c, convertType)),
    };
    if (v.security) {
      if (traits.security) next.security = v.security;
      else note("dropped", v.name, message("conversion.view.security"));
    }
    if (v.checkOption) {
      if (traits.checkOption) next.checkOption = v.checkOption;
      else note("dropped", v.name, message("conversion.view.checkOption"));
    }
    if (!v.materialized) return next;
    if (traits.materialized) next.materialized = true;
    else {
      note("check", v.name, message("conversion.plainView"));
    }
    for (const i of v.indexes ?? []) note("dropped", `${v.name}.${i.name}`, message("term.indexes"));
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
