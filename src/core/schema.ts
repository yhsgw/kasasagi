// ファイルの形の定義。型、検証、JSON Schema は、すべてここから作る。DB の種類によって、少しずつ違う。
// Zod を画面に含めないため、画面から使うもの(関数と定数)は model.ts に置く。
import * as z from "zod";
import type { Dialect } from "./dialects/dialect.ts";
import { dialectOf } from "./dialects/index.ts";
import {
  CARDINALITIES,
  type Database,
  FORMAT,
  formatVersionOf,
  nameProblem,
  REFERENTIAL_ACTIONS,
} from "./model.ts";

z.config(z.locales.ja());

const checked = (problem: (s: string) => string | undefined) =>
  z.string().check((ctx) => {
    const message = problem(ctx.value);
    if (message) ctx.issues.push({ code: "custom", message, input: ctx.value });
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
  const field = schema && Name.describe(schema.description);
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

  return z.strictObject({
    format: z.literal(FORMAT),
    formatVersion: z.literal(formatVersionOf(database)),
    name: Name.describe("モデルの名前"),
    database: z.literal(database),
    ...schemaField(dialect.schema),
    domains: z.array(Domain).default([]),
    tables: z.array(Table),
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
export type Domain = Model["domains"][number];
export type Relation = z.infer<typeof Relation>;
export type Position = z.infer<typeof Position>;
