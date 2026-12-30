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
import type { Path } from "./place.ts";

/** zod の文。言語を全体の設定にすると、言語の違う画面の文が混ざるので、読むたびに渡す */
export const ZOD_TEXTS: Record<Language, z.core.$ZodErrorMap> = {
  ja: z.locales.ja().localeError,
  en: z.locales.en().localeError,
};

/** JSON Schema に書く説明。日本語と英語を組にして持ち、書き出すときに片方を選ぶ */
const text = (ja: string, en: string) => JSON.stringify({ ja, en });

const checked = (problem: (s: string) => Message | undefined) =>
  z.string().check((ctx) => {
    const found = problem(ctx.value);
    if (found) ctx.issues.push({ code: "custom", params: { found }, input: ctx.value });
  });

const Name = checked(nameProblem).describe(text("物理名", "Physical name"));
const LogicalName = checked(nameProblem).describe(text("論理名(1 行)", "Logical name (one line)"));
const Text = z.string().min(1);
const Columns = z.array(Name).min(1);

const Action = z.enum(REFERENTIAL_ACTIONS);

const Cardinality = z.enum(CARDINALITIES);

const PrimaryKey = z.strictObject({
  name: Name.optional().describe(
    text("省略すると DB の既定の名前になる", "If omitted, the database gives it its default name"),
  ),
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
  name: Name.describe(text("外部キー制約の名前", "Name of the foreign key constraint")),
  parent: RelationEnd,
  child: RelationEnd,
  childCardinality: Cardinality.describe(
    text("親 1 件に対する子の件数", "Cardinality: the number of children for each parent"),
  ),
  onDelete: Action.optional(),
  onUpdate: Action.optional(),
});

const Position = z.strictObject({ x: z.int(), y: z.int() });

/** 有無と、必須かどうかは DB の種類で違うが、型の上では省けるものとして扱う */
function schemaField(schema: Dialect["schema"]) {
  const field =
    schema &&
    Name.describe(text(translator("ja").say(schema.description), translator("en").say(schema.description)));
  return (field ? { schema: schema.required ? field : field.optional() } : {}) as {
    schema: z.ZodOptional<typeof Name>;
  };
}

/** パーティションとクラスタリング。型の上では、どの DB にもある省ける項目として扱う */
function storageFields(storage: Dialect["storage"]) {
  const fields = {
    partitionBy: Text.optional().describe(text("PARTITION BY の式", "The PARTITION BY expression")),
    clusterBy: z
      .array(Name)
      .min(1)
      .max(storage?.maxCluster ?? 0)
      .optional()
      .describe(
        text("CLUSTER BY のカラム。並び順に意味がある", "The CLUSTER BY columns. Their order matters"),
      ),
  };
  return (storage ? fields : {}) as typeof fields;
}

const Line = checked((s) => (/[\r\n]/.test(s) ? message("file.oneLine") : undefined));
const Minutes = z.number().positive();

/** ビューの指定。DB によって、使えるものだけがある。型の上では、どの DB にもある省ける項目として扱う */
function viewFields({ views, storage }: Dialect) {
  const fields = {
    security: z
      .enum(VIEW_SECURITIES)
      .optional()
      .describe(
        text(
          "invoker なら、呼び出した人の権限で動く",
          "With invoker, the view runs with the privileges of the user who uses it",
        ),
      ),
    checkOption: z
      .enum(CHECK_OPTIONS)
      .optional()
      .describe(
        text(
          "ビューを通した更新で、条件に合わない行を断る。local は、このビューの条件だけを調べる",
          "Rejects rows written through the view that don't match its condition. With local, only the condition of this view is checked",
        ),
      ),
    materialized: z
      .literal(true)
      .optional()
      .describe(
        text(
          "結果を保存しておくビュー(マテリアライズドビュー)",
          "A view that stores its result (materialized view)",
        ),
      ),
    indexes: z
      .array(Index)
      .optional()
      .describe(text("マテリアライズドビューのインデックス", "Indexes of the materialized view")),
    noData: z
      .literal(true)
      .optional()
      .describe(
        text(
          "作るときに中身を入れない(WITH NO DATA)",
          "Creates the view without filling it with data (WITH NO DATA)",
        ),
      ),
    autoRefresh: z
      .literal(false)
      .optional()
      .describe(text("false なら、自動では更新しない", "With false, the view isn't refreshed automatically")),
    refreshMinutes: Minutes.optional().describe(
      text("自動で更新する間隔(分)", "Interval between automatic refreshes, in minutes"),
    ),
    stalenessMinutes: z
      .int()
      .positive()
      .optional()
      .describe(text("許す古さ(分)。max_staleness", "Maximum staleness, in minutes (max_staleness)")),
    nonIncremental: z
      .literal(true)
      .optional()
      .describe(
        text(
          "差分だけでは更新できない SELECT 文を許す(allow_non_incremental_definition)",
          "Allows a SELECT statement that can't be refreshed incrementally (allow_non_incremental_definition)",
        ),
      ),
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
  const TypeExpr = checked(dialect.typeProblem).describe(
    text(`${dialect.label} の型`, `${dialect.label} data type`),
  );

  const Column = z.strictObject({
    name: Name,
    logicalName: LogicalName.optional(),
    type: TypeExpr.optional().describe(
      text("type と domain は、どちらか一方だけを書く", "Write either type or domain, but not both"),
    ),
    domain: Name.optional().describe(
      text("domains にある型ドメインの名前", "Name of a domain defined in domains"),
    ),
    notNull: z.boolean().optional(),
    default: Text.optional().describe(text("デフォルト値の SQL 式", "Default value, as an SQL expression")),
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
    type: TypeExpr.optional().describe(
      text("表示だけに使う。DDL には書かない", "Only shown in the diagram. Not output in DDL"),
    ),
    comment: Text.optional(),
  });

  const View = z.strictObject({
    name: Name.describe(
      text("物理名。テーブルとも重複できない", "Physical name. A view can't have the same name as a table"),
    ),
    logicalName: LogicalName.optional(),
    comment: Text.optional(),
    sql: z
      .array(Line)
      .default([])
      .describe(
        text(
          "SELECT 文。1 行を 1 つの要素にする。最後の ; は書かない",
          "The SELECT statement, with one array element for each line. Leave out the ; at the end",
        ),
      ),
    columns: z
      .array(ViewColumn)
      .default([])
      .describe(
        text(
          "SELECT 文が出力するカラム。並び順は SELECT 文と同じ",
          "The columns that the SELECT statement outputs, in the same order",
        ),
      ),
    ...viewFields(dialect),
  });

  return z.strictObject({
    format: z.literal(FORMAT),
    formatVersion: z
      .literal([formatVersionOf(database, false), FORMAT_VERSION])
      .describe(
        text(
          `ビューがあれば ${FORMAT_VERSION}、なければ ${formatVersionOf(database, false)}`,
          `${FORMAT_VERSION} if there are views, ${formatVersionOf(database, false)} if not`,
        ),
      ),
    name: Name.describe(text("モデルの名前", "Name of the model")),
    database: z.literal(database),
    ...schemaField(dialect.schema),
    domains: z.array(Domain).default([]),
    tables: z.array(Table),
    views: z.array(View).default([]),
    relations: z.array(Relation).default([]),
    layout: z.record(z.string(), Position).default({}),
  });
}

/** そこで使える項目の名前。形の定義をたどって求める。項目を持つところでなければ undefined */
export function propertiesAt(schema: ReturnType<typeof modelSchema>, path: Path): string[] | undefined {
  let at = inner(schema);
  for (const key of path) {
    if (at instanceof z.ZodObject) at = inner(at.shape[key]);
    else if (at instanceof z.ZodArray) at = inner(at.element);
    else if (at instanceof z.ZodRecord) at = inner(at.valueType);
    else return undefined;
  }
  return at instanceof z.ZodObject ? Object.keys(at.shape) : undefined;
}
/** 省けることと既定値の指定を外す */
const inner = (schema: unknown): unknown =>
  schema instanceof z.ZodOptional || schema instanceof z.ZodDefault ? inner(schema.unwrap()) : schema;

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
