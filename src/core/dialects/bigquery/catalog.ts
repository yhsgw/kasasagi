// bq show が書き出した JSON(REST API の Table)を、モデルに変換する。
import * as z from "zod";
import { compare, freeName, type Model, type Table } from "../../model.ts";
import { type DefinedColumn, type DefinedTable, modelFromTables } from "../definition.ts";
import type { Skipped } from "../dialect.ts";
import { compareNotes, type NoteCode, type Skip, skipInto } from "../notes.ts";
import type { DefinedView } from "../view-definition.ts";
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
  view: z
    .object({
      query: Text,
      useLegacySql: z.boolean().nullish(),
      userDefinedFunctionResources: z.array(z.unknown()).nullish(),
      privacyPolicy: z.unknown().optional(),
    })
    .nullish(),
  materializedView: z
    .object({
      query: Text,
      enableRefresh: z.boolean().nullish(),
      refreshIntervalMs: Int,
      allowNonIncrementalDefinition: z.boolean().nullish(),
    })
    .nullish(),
  maxStaleness: Text,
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
      if (parts.length === 0) throw new Error("no JSON");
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
const KINDS: Record<string, NoteCode | undefined> = {
  EXTERNAL: "externalTable",
  SNAPSHOT: "snapshot",
};

export function modelFromDefinition(
  name: string,
  found: readonly BigQueryTable[],
): { model: Model; skipped: Skipped[] } {
  const skipped: Skipped[] = [];
  const skip = skipInto(skipped);
  const all = [...found].sort((a, b) => compare(a.tableReference.tableId, b.tableReference.tableId));
  const dataset =
    all.find((t) => isTable(t) || isView(t))?.tableReference.datasetId ??
    all[0]?.tableReference.datasetId ??
    "";
  const tables = new Map<string, DefinedTable>();
  const views = new Map<string, DefinedView>();
  for (const t of all) {
    const { datasetId, tableId } = t.tableReference;
    if (!isTable(t) && !isView(t))
      skip(KINDS[t.type ?? ""] ?? "notTable", tableId, KINDS[t.type ?? ""] ? "" : (t.type ?? ""));
    else if (datasetId !== dataset)
      skip("otherDataset", `${datasetId}.${tableId}`, { code: "onlyDataset", dataset });
    else if (tables.has(tableId) || views.has(tableId)) continue;
    else if (isView(t)) views.set(tableId, convertView(t, skip));
    else tables.set(tableId, convertTable(t, skip));
  }
  const model = modelFromTables("bigquery", name, [...tables.values()], skipped, [...views.values()]);
  return {
    model: { ...model, ...(dataset === "" ? {} : { schema: dataset }) },
    skipped: skipped.sort(compareNotes),
  };
}

const isTable = (t: BigQueryTable): boolean => (t.type ?? "TABLE") === "TABLE";
const isView = (t: BigQueryTable): boolean => t.type === "VIEW" || t.type === "MATERIALIZED_VIEW";

function convertView(t: BigQueryTable, skip: Skip): DefinedView {
  const { tableId } = t.tableReference;
  const materialized = t.type === "MATERIALIZED_VIEW";
  noteTableSettings(t, materialized ? "materializedViewOption" : "viewOption", skip);
  const fields = t.schema?.fields ?? [];
  for (const f of fields) noteSettings(tableId, `${tableId}.${f.name}`, f, skip);
  // 書かれていないときも、古い SQL を意味する
  const legacy = !materialized && t.view?.useLegacySql !== false;
  const query = (materialized ? t.materializedView?.query : t.view?.query) || null;
  if (legacy) {
    skip("legacyView", tableId, { code: "columnsOnlyLegacy" }, tableId);
  } else if (query === null) skip("viewDefinition", tableId, { code: "columnsOnly" }, tableId);
  if (t.view?.userDefinedFunctionResources?.length)
    skip("viewOption", tableId, { code: "viewFunctions" }, tableId);
  if (t.view?.privacyPolicy) skip("viewOption", tableId, "privacy_policy", tableId);
  return {
    name: tableId,
    comment: t.description ?? null,
    sql: legacy ? null : (query?.replace(/;\s*$/, "") ?? null),
    columns: fields.map((f) => ({
      name: f.name,
      type: canonicalType(typeOf(f)),
      comment: f.description ?? null,
    })),
    ...(materialized ? { materialized: true, ...materializedSettings(t, skip) } : {}),
  };
}

/** 更新の間隔を指定しないときの値 */
const DEFAULT_REFRESH = 30;

function materializedSettings(t: BigQueryTable, skip: Skip): Partial<DefinedView> {
  const { enableRefresh, refreshIntervalMs, allowNonIncrementalDefinition } = t.materializedView ?? {};
  const refresh = Number(refreshIntervalMs ?? DEFAULT_REFRESH * 60_000) / 60_000;
  const staleness = minutesOf(t.maxStaleness);
  if (t.maxStaleness && staleness === undefined)
    skip(
      "materializedViewOption",
      t.tableReference.tableId,
      `max_staleness(${t.maxStaleness})`,
      t.tableReference.tableId,
    );
  return {
    ...partitioning(t),
    ...(t.clustering?.fields?.length ? { clusterBy: t.clustering.fields } : {}),
    ...(enableRefresh === false ? { autoRefresh: false } : {}),
    ...(refresh > 0 && refresh !== DEFAULT_REFRESH ? { refreshMinutes: refresh } : {}),
    ...(staleness === undefined ? {} : { stalenessMinutes: staleness }),
    ...(allowNonIncrementalDefinition ? { nonIncremental: true } : {}),
  };
}

/** 年-月 日 時:分:秒 の形の長さ。分で表せないものは undefined */
function minutesOf(interval: string | null | undefined): number | undefined {
  const m = interval?.match(/^0-0 (\d+) (\d+):(\d+):0+(?:\.0+)?$/);
  if (!m) return undefined;
  const minutes = Number(m[1]) * 24 * 60 + Number(m[2]) * 60 + Number(m[3]);
  return minutes > 0 ? minutes : undefined;
}

function noteTableSettings(t: BigQueryTable, code: NoteCode, skip: Skip): void {
  const named = (value: unknown, name: string) => (value ? name : undefined);
  const settings = [
    ["friendlyName", t.friendlyName],
    ["labels", Object.keys(t.labels ?? {}).join(", ")],
    ["expiration", named(t.expirationTime, "expiration_timestamp")],
    ["partitionExpiration", named(t.timePartitioning?.expirationMs, "partition_expiration_days")],
    ["partitionFilter", named(t.requirePartitionFilter, "require_partition_filter")],
    ["collationSetting", t.defaultCollation],
    ["roundingMode", t.defaultRoundingMode],
    ["encryptionKey", named(t.encryptionConfiguration, "kms_key_name")],
  ] as const;
  for (const [what, value] of settings)
    if (value) skip(code, t.tableReference.tableId, { code: what, value }, t.tableReference.tableId);
}

function convertTable(t: BigQueryTable, skip: Skip): DefinedTable {
  const { tableId, datasetId } = t.tableReference;
  noteTableSettings(t, "tableOption", skip);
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
  noteSettings(table, label, f, skip);
  const required = f.mode?.toUpperCase() === "REQUIRED";
  const generated = f.generatedColumn;
  const expression = generated?.generatedExpressionInfo?.generationExpression;
  if (expression) skip("generated", label, expression, table);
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
function noteSettings(table: string, label: string, f: Field, skip: Skip): void {
  if (f.collation) skip("columnOption", label, { code: "collationSetting", value: f.collation }, table);
  if (f.roundingMode) skip("columnOption", label, { code: "roundingMode", value: f.roundingMode }, table);
  if (f.policyTags?.names?.length || f.dataPolicies?.length)
    skip("columnOption", label, { code: "accessControl" }, table);
  for (const inner of f.fields ?? []) {
    const name = `${label}.${inner.name}`;
    if (inner.description) skip("nestedDescription", name, inner.description, table);
    if (inner.defaultValueExpression) skip("nestedDefault", name, inner.defaultValueExpression, table);
    noteSettings(table, name, inner, skip);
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
