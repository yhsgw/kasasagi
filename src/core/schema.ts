// ファイルの形の定義。型、検証、JSON Schema は、すべてここから作る。DB の種類によって、少しずつ違う。
// Zod を画面に含めないため、画面から使うもの(関数と定数)は model.ts に置く。

import * as z from "zod";
import type { Language } from "../i18n/languages.ts";
import { type Message, message, translator } from "../i18n/message.ts";
import type { Dialect } from "./dialects/dialect.ts";
import { dialectOf } from "./dialects/index.ts";
import {
  CARDINALITIES,
  CHECK_OPTIONS,
  type Database,
  FORMAT,
  FORMAT_VERSION,
  formatVersionOf,
  nameProblem,
  REFERENTIAL_ACTIONS,
  VIEW_SECURITIES,
} from "./model.ts";

/** zod の文。言語を全体の設定にすると、言語の違う画面の文が混ざるので、読むたびに渡す */
export const ZOD_TEXTS: Record<Language, z.core.$ZodErrorMap> = {
  ja: z.locales.ja().localeError,
  en: z.locales.en().localeError,
};

const checked = (problem: (s: string) => Message | undefined) =>
  z.string().check((ctx) => {
    const found = problem(ctx.value);
    if (found) ctx.issues.push({ code: "custom", params: { found }, input: ctx.value });
  });

const Name = checked(nameProblem).describe("物理名");
const LogicalName = checked(nameProblem).describe("論理名(1 行)");
const Text = z.string().min(1);
const Columns = z.array(Name).min(1);

const Action = z.enum(REFERENTIAL_ACTIONS);

const Cardinality = z.enum(CARDINALITIES);

const PrimaryKey = z.strictObject({
  name: Name.optional().describe("省略すると DB の既定の名前になる"),
  columns: Columns,
});

const Unique = z.strictObject({ name: Name, columns: Columns });

const IndexColumn = z.strictObject({ name: Name, order: z.enum(["asc", "desc"]).optional() });

const Index = z.strictObject({
  name: Name,
  unique: z.boolean().optional(),
  columns: z.array(IndexColumn).min(1),
});

const RelationEnd = z.strictObject({ table: Name, columns: Columns });

const Relation = z.strictObject({
  name: Name.describe("外部キー制約の名前"),
  parent: RelationEnd,
  child: RelationEnd,
  childCardinality: Cardinality.describe("親 1 件に対する子の件数"),
  onDelete: Action.optional(),
  onUpdate: Action.optional(),
});

const Position = z.strictObject({ x: z.int(), y: z.int() });

/** 有無と、必須かどうかは DB の種類で違うが、型の上では省けるものとして扱う */
function schemaField(schema: Dialect["schema"]) {
  const field = schema && Name.describe(translator("ja").say(schema.description));
  return (field ? { schema: schema.required ? field : field.optional() } : {}) as {
    schema: z.ZodOptional<typeof Name>;
  };
}

/** パーティションとクラスタリング。型の上では、どの DB にもある省ける項目として扱う */
function storageFields(storage: Dialect["storage"]) {
  const fields = {
    partitionBy: Text.optional().describe("PARTITION BY の式"),
    clusterBy: z
      .array(Name)
      .min(1)
      .max(storage?.maxCluster ?? 0)
      .optional()
      .describe("CLUSTER BY のカラム。並び順に意味がある"),
  };
  return (storage ? fields : {}) as typeof fields;
}

const Line = checked((s) => (/[\r\n]/.test(s) ? message("file.oneLine") : undefined));
const Minutes = z.number().positive();

/** ビューの指定。DB によって、使えるものだけがある。型の上では、どの DB にもある省ける項目として扱う */
function viewFields({ views, storage }: Dialect) {
  const fields = {
    security: z.enum(VIEW_SECURITIES).optional().describe("invoker なら、呼び出した人の権限で動く"),
    checkOption: z
      .enum(CHECK_OPTIONS)
      .optional()
      .describe("ビューを通した更新で、条件に合わない行を断る。local は、このビューの条件だけを調べる"),
    materialized: z.literal(true).optional().describe("結果を保存しておくビュー(マテリアライズドビュー)"),
    indexes: z.array(Index).optional().describe("マテリアライズドビューのインデックス"),
    noData: z.literal(true).optional().describe("作るときに中身を入れない(WITH NO DATA)"),
    autoRefresh: z.literal(false).optional().describe("false なら、自動では更新しない"),
    refreshMinutes: Minutes.optional().describe("自動で更新する間隔(分)"),
    stalenessMinutes: z.int().positive().optional().describe("許す古さ(分)。max_staleness"),
    nonIncremental: z
      .literal(true)
      .optional()
      .describe("差分だけでは更新できない SELECT 文を許す(allow_non_incremental_definition)"),
  };
  const { materialized } = views;
  const allowed = {
    ...(views.security ? { security: fields.security } : {}),
    ...(views.checkOption ? { checkOption: fields.checkOption } : {}),
    ...(materialized ? { materialized: fields.materialized } : {}),
    ...(materialized === "postgresql" ? { indexes: fields.indexes, noData: fields.noData } : {}),
    ...(materialized === "bigquery"
      ? {
          ...storageFields(storage),
          autoRefresh: fields.autoRefresh,
          refreshMinutes: fields.refreshMinutes,
          stalenessMinutes: fields.stalenessMinutes,
          nonIncremental: fields.nonIncremental,
        }
      : {}),
  };
  return allowed as typeof fields & ReturnType<typeof storageFields>;
}

/** database の値ごとの、モデルの形 */
export function modelSchema(database: Database) {
  const dialect = dialectOf({ database });
  const TypeExpr = checked(dialect.typeProblem).describe(`${dialect.label} の型`);

  const Column = z.strictObject({
    name: Name,
    logicalName: LogicalName.optional(),
    type: TypeExpr.optional().describe("type と domain は、どちらか一方だけを書く"),
    domain: Name.optional().describe("domains にある型ドメインの名前"),
    notNull: z.boolean().optional(),
    default: Text.optional().describe("デフォルト値の SQL 式"),
    identity: z.enum(dialect.identities.map(([value]) => value)).optional(),
    comment: Text.optional(),
  });

  const Table = z.strictObject({
    name: Name,
    logicalName: LogicalName.optional(),
    comment: Text.optional(),
    columns: z.array(Column),
    primaryKey: PrimaryKey.optional(),
    uniques: z.array(Unique).optional(),
    indexes: z.array(Index).optional(),
    ...storageFields(dialect.storage),
  });

  const Domain = z.strictObject({ name: Name, type: TypeExpr, comment: Text.optional() });

  const ViewColumn = z.strictObject({
    name: Name,
    logicalName: LogicalName.optional(),
    type: TypeExpr.optional().describe("表示だけに使う。DDL には書かない"),
    comment: Text.optional(),
  });

  const View = z.strictObject({
    name: Name.describe("物理名。テーブルとも重複できない"),
    logicalName: LogicalName.optional(),
    comment: Text.optional(),
    sql: z.array(Line).default([]).describe("SELECT 文。1 行を 1 つの要素にする。最後の ; は書かない"),
    columns: z.array(ViewColumn).default([]).describe("SELECT 文が出力するカラム。並び順は SELECT 文と同じ"),
    ...viewFields(dialect),
  });

  return z.strictObject({
    format: z.literal(FORMAT),
    formatVersion: z
      .literal([formatVersionOf(database, false), FORMAT_VERSION])
      .describe(`ビューがあれば ${FORMAT_VERSION}、なければ ${formatVersionOf(database, false)}`),
    name: Name.describe("モデルの名前"),
    database: z.literal(database),
    ...schemaField(dialect.schema),
    domains: z.array(Domain).default([]),
    tables: z.array(Table),
    views: z.array(View).default([]),
    relations: z.array(Relation).default([]),
    layout: z.record(z.string(), Position).default({}),
  });
}

export type Model = z.infer<ReturnType<typeof modelSchema>>;
export type Table = Model["tables"][number];
export type Column = Table["columns"][number];
export type PrimaryKey = z.infer<typeof PrimaryKey>;
export type Unique = z.infer<typeof Unique>;
export type Index = z.infer<typeof Index>;
export type IndexColumn = z.infer<typeof IndexColumn>;
export type View = Model["views"][number];
export type ViewColumn = View["columns"][number];
export type Domain = Model["domains"][number];
export type Relation = z.infer<typeof Relation>;
export type Position = z.infer<typeof Position>;
