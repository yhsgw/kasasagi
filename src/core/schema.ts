// ファイルの形の定義。型、検証、JSON Schema は、すべてここから作る。
// Zod を画面に含めないため、画面から使うもの(関数と定数)は model.ts に置く。
import * as z from "zod";
import {
  CARDINALITIES,
  FORMAT,
  FORMAT_VERSION,
  nameProblem,
  REFERENTIAL_ACTIONS,
  typeProblem,
} from "./model.ts";

z.config(z.locales.ja());

const checked = (problem: (s: string) => string | undefined) =>
  z.string().check((ctx) => {
    const message = problem(ctx.value);
    if (message) ctx.issues.push({ code: "custom", message, input: ctx.value });
  });

const Name = checked(nameProblem).describe("物理名");
const LogicalName = checked(nameProblem).describe("論理名(1 行)");
const TypeExpr = checked(typeProblem).describe("PostgreSQL の型");
const Text = z.string().min(1);
const Columns = z.array(Name).min(1);

const Action = z.enum(REFERENTIAL_ACTIONS);

const Cardinality = z.enum(CARDINALITIES);

const Column = z.strictObject({
  name: Name,
  logicalName: LogicalName.optional(),
  type: TypeExpr.optional().describe("type と domain は、どちらか一方だけを書く"),
  domain: Name.optional().describe("domains にある型ドメインの名前"),
  notNull: z.boolean().optional(),
  default: Text.optional().describe("デフォルト値の SQL 式"),
  identity: z.enum(["always", "byDefault"]).optional(),
  comment: Text.optional(),
});

const PrimaryKey = z.strictObject({
  name: Name.optional().describe("省略すると PostgreSQL の既定の名前になる"),
  columns: Columns,
});

const Unique = z.strictObject({ name: Name, columns: Columns });

const IndexColumn = z.strictObject({ name: Name, order: z.enum(["asc", "desc"]).optional() });

const Index = z.strictObject({
  name: Name,
  unique: z.boolean().optional(),
  columns: z.array(IndexColumn).min(1),
});

const Table = z.strictObject({
  name: Name,
  logicalName: LogicalName.optional(),
  comment: Text.optional(),
  columns: z.array(Column),
  primaryKey: PrimaryKey.optional(),
  uniques: z.array(Unique).optional(),
  indexes: z.array(Index).optional(),
});

const Domain = z.strictObject({ name: Name, type: TypeExpr, comment: Text.optional() });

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

export const ModelSchema = z.strictObject({
  format: z.literal(FORMAT),
  formatVersion: z.literal(FORMAT_VERSION),
  name: Name.describe("モデルの名前"),
  database: z.literal("postgresql"),
  schema: Name.describe("PostgreSQL のスキーマ名"),
  domains: z.array(Domain).default([]),
  tables: z.array(Table),
  relations: z.array(Relation).default([]),
  layout: z.record(z.string(), Position).default({}),
});

export type Model = z.infer<typeof ModelSchema>;
export type Table = z.infer<typeof Table>;
export type Column = z.infer<typeof Column>;
export type PrimaryKey = z.infer<typeof PrimaryKey>;
export type Unique = z.infer<typeof Unique>;
export type Index = z.infer<typeof Index>;
export type IndexColumn = z.infer<typeof IndexColumn>;
export type Domain = z.infer<typeof Domain>;
export type Relation = z.infer<typeof Relation>;
export type Position = z.infer<typeof Position>;
