// bq show が書き出した JSON(REST API の Table)を、モデルに変換する。
import * as z from "zod";
import { compare, freeName, type Model, type Table } from "../../model.ts";
import { type DefinedColumn, type DefinedTable, modelFromTables } from "../definition.ts";
import type { Skipped } from "../dialect.ts";
import { withPartitionColumn } from "./partition.ts";
import { canonicalType } from "./types.ts";

const Text = z.string().nullish();
/** 64 ビットの整数は、文字列で書かれる */
const Int = z.union([z.string(), z.number()]).nullish();
const Reference = z.object({ datasetId: z.string(), tableId: z.string() });

const FieldBase = z.object({
  name: z.string(),
  type: z.string(),
  mode: Text,
  description: Text,
  maxLength: Int,
  precision: Int,
  scale: Int,
  roundingMode: Text,
  collation: Text,
  defaultValueExpression: Text,
  policyTags: z.object({ names: z.array(z.string()).nullish() }).nullish(),
  dataPolicies: z.array(z.unknown()).nullish(),
  rangeElementType: z.object({ type: z.string() }).nullish(),
  generatedColumn: z
    .object({
      generatedMode: Text,
      generatedExpressionInfo: z.object({ generationExpression: Text }).nullish(),
    })
    .nullish(),
});
type Field = z.infer<typeof FieldBase> & { fields?: Field[] | null | undefined };
const Field: z.ZodType<Field> = FieldBase.extend({
  get fields() {
    return z.array(Field).nullish();
  },
});

const Definition = z.object({
  tableReference: Reference,
  type: Text,
  friendlyName: Text,
  description: Text,
  labels: z.record(z.string(), z.unknown()).nullish(),
  schema: z.object({ fields: z.array(Field).nullish() }).nullish(),
  timePartitioning: z.object({ type: z.string(), field: Text, expirationMs: Int }).nullish(),
  rangePartitioning: z
    .object({ field: z.string(), range: z.object({ start: Int, end: Int, interval: Int }) })
    .nullish(),
  clustering: z.object({ fields: z.array(z.string()).nullish() }).nullish(),
  requirePartitionFilter: z.boolean().nullish(),
  expirationTime: Int,
  defaultCollation: Text,
  defaultRoundingMode: Text,
  encryptionConfiguration: z.unknown().optional(),
  tableConstraints: z
    .object({
      primaryKey: z.object({ columns: z.array(z.string()) }).nullish(),
      foreignKeys: z
        .array(
          z.object({
            name: Text,
            referencedTable: Reference,
            columnReferences: z.array(
              z.object({ referencingColumn: z.string(), referencedColumn: z.string() }),
            ),
          }),
        )
        .nullish(),
    })
    .nullish(),
});
export type BigQueryTable = z.infer<typeof Definition>;

/** つなげて書かれた JSON を、1 つずつに分ける */
export function splitJson(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  // 長い文字列や、閉じない引用符でも止まらないように、正規表現は使わない
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"') {
      at++;
      while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
    } else if (char === "{" || char === "[") {
      if (depth++ === 0) start = at;
    } else if (char === "}" || char === "]") {
      if (--depth === 0) parts.push(text.slice(start, at + 1));
      if (depth < 0) return [];
    }
  }
  return depth === 0 ? parts : [];
}

/** 読めない内容なら undefined */
export function parseDefinition(texts: readonly string[]): BigQueryTable[] | undefined {
  try {
    const values = texts.flatMap((t) => {
      const parts = splitJson(t.replace(/^\uFEFF/, ""));
      if (parts.length === 0) throw new Error("JSON がありません");
      return parts.flatMap((p): unknown => JSON.parse(p));
    });
    const parsed = z.array(Definition).min(1).safeParse(values);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // JSON の誤りのほか、深すぎる入れ子
    return undefined;
  }
}

/** 型のほかに、図に出せるもの */
const KINDS: Record<string, string | undefined> = {
  VIEW: "ビュー",
  MATERIALIZED_VIEW: "マテリアライズドビュー",
  EXTERNAL: "外部テーブル",
  SNAPSHOT: "スナップショット",
};

type Skip = (kind: string, target: string, detail?: string) => void;

export function modelFromDefinition(
  name: string,
  found: readonly BigQueryTable[],
): { model: Model; skipped: Skipped[] } {
  const skipped: Skipped[] = [];
  const skip: Skip = (kind, target, detail = "") => skipped.push({ kind, name: target, detail });
  const all = [...found].sort((a, b) => compare(a.tableReference.tableId, b.tableReference.tableId));
  const dataset = all.find(isTable)?.tableReference.datasetId ?? all[0]?.tableReference.datasetId ?? "";
  const tables = new Map<string, DefinedTable>();
  for (const t of all) {
    const { datasetId, tableId } = t.tableReference;
    if (!isTable(t))
      skip(KINDS[t.type ?? ""] ?? "テーブルでないもの", tableId, KINDS[t.type ?? ""] ? "" : (t.type ?? ""));
    else if (datasetId !== dataset)
      skip("別のデータセット", `${datasetId}.${tableId}`, `${dataset} だけを取り込みました`);
    else if (!tables.has(tableId)) tables.set(tableId, convertTable(t, skip));
  }
  const model = modelFromTables("bigquery", name, [...tables.values()], skipped);
  return {
    model: { ...model, ...(dataset === "" ? {} : { schema: dataset }) },
    skipped: skipped.sort((a, b) => compare(a.kind, b.kind) || compare(a.name, b.name)),
  };
}

const isTable = (t: BigQueryTable): boolean => (t.type ?? "TABLE") === "TABLE";

function convertTable(t: BigQueryTable, skip: Skip): DefinedTable {
  const { tableId, datasetId } = t.tableReference;
  const settings: [string, unknown][] = [
    ["わかりやすい名前", t.friendlyName],
    ["ラベル", Object.keys(t.labels ?? {}).join(", ")],
    ["有効期限", t.expirationTime && "expiration_timestamp"],
    ["パーティションの有効期限", t.timePartitioning?.expirationMs && "partition_expiration_days"],
    ["パーティションでの絞り込みの必須", t.requirePartitionFilter && "require_partition_filter"],
    ["照合順序", t.defaultCollation],
    ["丸め方", t.defaultRoundingMode],
    ["暗号化の鍵", t.encryptionConfiguration && "kms_key_name"],
  ];
  for (const [what, value] of settings) if (value) skip("テーブルの指定", tableId, `${what}(${value})`);

  const { primaryKey, foreignKeys } = t.tableConstraints ?? {};
  const names: string[] = [];
  return {
    name: tableId,
    comment: t.description ?? null,
    columns: (t.schema?.fields ?? []).map((f) => convertColumn(tableId, f, skip)),
    ...(primaryKey?.columns.length ? { primaryKey: { columns: primaryKey.columns } } : {}),
    ...partitioning(t),
    ...(t.clustering?.fields?.length ? { clusterBy: t.clustering.fields } : {}),
    foreignKeys: (foreignKeys ?? []).map((f) => {
      const columns = f.columnReferences.map((c) => c.referencingColumn);
      const parent = f.referencedTable;
      const foreignKey = f.name || freeName([tableId, ...columns, "fkey"].join("_"), names);
      names.push(foreignKey);
      return {
        name: foreignKey,
        columns,
        parent: parent.datasetId === datasetId ? parent.tableId : `${parent.datasetId}.${parent.tableId}`,
        parentColumns: f.columnReferences.map((c) => c.referencedColumn),
      };
    }),
  };
}

function partitioning(t: BigQueryTable): Pick<Table, "partitionBy"> {
  if (t.rangePartitioning) {
    const { field, range } = t.rangePartitioning;
    const array = `GENERATE_ARRAY(${range.start}, ${range.end}, ${range.interval})`;
    return { partitionBy: withPartitionColumn(`RANGE_BUCKET(x, ${array})`, field) };
  }
  if (!t.timePartitioning) return {};
  const { type, field } = t.timePartitioning;
  const daily = type === "DAY";
  if (!field) return { partitionBy: daily ? "_PARTITIONDATE" : `TIMESTAMP_TRUNC(_PARTITIONTIME, ${type})` };
  const column = t.schema?.fields?.find((f) => f.name.toLowerCase() === field.toLowerCase());
  const base = column?.type.toUpperCase() ?? "";
  const plain = base === "DATE" ? "x" : "DATE(x)";
  return { partitionBy: withPartitionColumn(daily ? plain : `${base}_TRUNC(x, ${type})`, field) };
}

function convertColumn(table: string, f: Field, skip: Skip): DefinedColumn {
  const label = `${table}.${f.name}`;
  noteSettings(label, f, skip);
  const required = f.mode?.toUpperCase() === "REQUIRED";
  const generated = f.generatedColumn;
  const expression = generated?.generatedExpressionInfo?.generationExpression;
  if (expression) skip("生成列の式", label, expression);
  const identity = generated && !generated.generatedExpressionInfo;
  return {
    name: f.name,
    type: canonicalType(typeOf(f)),
    comment: f.description ?? null,
    ...(required ? { notNull: true } : {}),
    ...(f.defaultValueExpression ? { default: f.defaultValueExpression } : {}),
    ...(identity
      ? {
          identity:
            generated.generatedMode === "GENERATED_BY_DEFAULT" ? ("byDefault" as const) : ("always" as const),
        }
      : {}),
  };
}

/** モデルで扱えない指定を知らせる。入れ子の中も見る */
function noteSettings(label: string, f: Field, skip: Skip): void {
  if (f.collation) skip("カラムの指定", label, `照合順序(${f.collation})`);
  if (f.roundingMode) skip("カラムの指定", label, `丸め方(${f.roundingMode})`);
  if (f.policyTags?.names?.length || f.dataPolicies?.length) skip("カラムの指定", label, "アクセスの制限");
  for (const inner of f.fields ?? []) {
    const name = `${label}.${inner.name}`;
    if (inner.description) skip("入れ子のカラムの説明", name, inner.description);
    if (inner.defaultValueExpression)
      skip("入れ子のカラムのデフォルト値", name, inner.defaultValueExpression);
    noteSettings(name, inner, skip);
  }
}

/** API の型の名前と、SQL での名前 */
const LEGACY: Record<string, string | undefined> = { FLOAT: "FLOAT64", RECORD: "STRUCT" };

function typeOf(f: Field): string {
  const upper = f.type.toUpperCase();
  const base = LEGACY[upper] ?? upper;
  let type = base;
  if (base === "STRUCT") {
    const fields = (f.fields ?? []).map((x) => {
      const name = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(x.name) ? x.name : `\`${x.name}\``;
      return `${name} ${typeOf(x)}${x.mode?.toUpperCase() === "REQUIRED" ? " NOT NULL" : ""}`;
    });
    type = `STRUCT<${fields.join(", ")}>`;
  } else if (base === "RANGE") type = `RANGE<${f.rangeElementType?.type}>`;
  else if (f.maxLength) type = `${base}(${f.maxLength})`;
  else if (f.precision) type = `${base}(${f.precision}${f.scale ? `, ${f.scale}` : ""})`;
  return f.mode?.toUpperCase() === "REPEATED" ? `ARRAY<${type}>` : type;
}
