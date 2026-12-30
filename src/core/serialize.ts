// モデルファイル(.kasasagi.json)の書き出し。画面でも使うので、Zod を使う file.ts とは分ける。
import {
  type Column,
  compare,
  type Domain,
  formatVersionOf,
  type Index,
  type Model,
  type Relation,
  type Table,
  type View,
} from "./model.ts";

// 同じ内容なら必ず同じ文字列になるよう、並び順と改行位置をここで決める。

const byName = <T extends { name: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => compare(a.name, b.name));

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    const fields = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{ ${fields.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(", ")} }`;
  }
  return JSON.stringify(value);
}

type Field = [key: string, rendered: string | undefined];

function block(fields: Field[], indent: string): string {
  const lines = fields
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${indent}  ${JSON.stringify(k)}: ${v}`);
  return `{\n${lines.join(",\n")}\n${indent}}`;
}

function list(items: readonly string[] | undefined, indent: string): string | undefined {
  if (!items || items.length === 0) return undefined;
  return `[\n${items.map((i) => `${indent}  ${i}`).join(",\n")}\n${indent}]`;
}

const text = (v: string | undefined): string | undefined => (v === undefined ? undefined : JSON.stringify(v));

const column = (c: Column) =>
  inline({
    name: c.name,
    logicalName: c.logicalName,
    type: c.type,
    domain: c.domain,
    notNull: c.notNull || undefined,
    default: c.default,
    identity: c.identity,
    comment: c.comment,
  });

export const writeDomain = (d: Domain): string => inline({ name: d.name, type: d.type, comment: d.comment });

const index = (i: Index) =>
  inline({
    name: i.name,
    unique: i.unique || undefined,
    columns: i.columns.map((c) => ({ name: c.name, order: c.order === "desc" ? "desc" : undefined })),
  });

export function writeTable(t: Table): string {
  const at = "    ";
  return block(
    [
      ["name", text(t.name)],
      ["logicalName", text(t.logicalName)],
      ["comment", text(t.comment)],
      ["columns", list(t.columns.map(column), `${at}  `) ?? "[]"],
      ["primaryKey", t.primaryKey && inline({ name: t.primaryKey.name, columns: t.primaryKey.columns })],
      [
        "uniques",
        list(
          byName(t.uniques ?? []).map((u) => inline({ name: u.name, columns: u.columns })),
          `${at}  `,
        ),
      ],
      ["indexes", list(byName(t.indexes ?? []).map(index), `${at}  `)],
      ["partitionBy", text(t.partitionBy)],
      ["clusterBy", t.clusterBy && inline(t.clusterBy)],
    ],
    at,
  );
}

const raw = (v: boolean | number | undefined): string | undefined =>
  v === undefined ? undefined : String(v);

export function writeView(v: View): string {
  const at = "    ";
  return block(
    [
      ["name", text(v.name)],
      ["logicalName", text(v.logicalName)],
      ["comment", text(v.comment)],
      ["materialized", raw(v.materialized)],
      ["security", text(v.security)],
      ["checkOption", text(v.checkOption)],
      // 1 行を 1 つの要素にして、変えた行だけが差分になるようにする
      [
        "sql",
        list(
          v.sql.map((line) => JSON.stringify(line)),
          `${at}  `,
        ),
      ],
      [
        "columns",
        list(
          v.columns.map((c) =>
            inline({ name: c.name, logicalName: c.logicalName, type: c.type, comment: c.comment }),
          ),
          `${at}  `,
        ),
      ],
      ["indexes", list(byName(v.indexes ?? []).map(index), `${at}  `)],
      ["noData", raw(v.noData)],
      ["partitionBy", text(v.partitionBy)],
      ["clusterBy", v.clusterBy && inline(v.clusterBy)],
      ["autoRefresh", raw(v.autoRefresh)],
      ["refreshMinutes", raw(v.refreshMinutes)],
      ["stalenessMinutes", raw(v.stalenessMinutes)],
      ["nonIncremental", raw(v.nonIncremental)],
    ],
    at,
  );
}

export function writeRelation(r: Relation): string {
  const action = (a: Relation["onDelete"]) => (a === "noAction" ? undefined : text(a));
  return block(
    [
      ["name", text(r.name)],
      ["parent", inline({ table: r.parent.table, columns: r.parent.columns })],
      ["child", inline({ table: r.child.table, columns: r.child.columns })],
      ["childCardinality", text(r.childCardinality)],
      ["onDelete", action(r.onDelete)],
      ["onUpdate", action(r.onUpdate)],
    ],
    "    ",
  );
}

/** ファイルに書く順に並べたもの */
export const inFileOrder = (model: Model): Pick<Model, "domains" | "tables" | "views" | "relations"> => ({
  domains: byName(model.domains),
  tables: byName(model.tables),
  views: byName(model.views),
  relations: [...model.relations].sort(
    (a, b) => compare(a.name, b.name) || compare(a.child.table, b.child.table),
  ),
});

export function serializeModel(model: Model): string {
  const { domains, tables, views, relations } = inFileOrder(model);
  const layout = Object.entries(model.layout)
    .sort(([a], [b]) => compare(a, b))
    .map(([name, p]) => `${JSON.stringify(name)}: ${inline({ x: p.x, y: p.y })}`);
  const body = block(
    [
      ["format", text(model.format)],
      ["formatVersion", String(formatVersionOf(model.database, model.views.length > 0))],
      ["name", text(model.name)],
      ["database", text(model.database)],
      ["schema", text(model.schema)],
      ["domains", list(domains.map(writeDomain), "  ")],
      ["tables", list(tables.map(writeTable), "  ") ?? "[]"],
      ["views", list(views.map(writeView), "  ")],
      ["relations", list(relations.map(writeRelation), "  ")],
      ["layout", layout.length > 0 ? `{\n    ${layout.join(",\n    ")}\n  }` : undefined],
    ],
    "",
  );
  return `${body}\n`;
}
