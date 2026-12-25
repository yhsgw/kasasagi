// 大きなモデルを作る。テストと性能測定で使う。乱数の種を固定し、毎回同じものを作る。
import type { Column, Model, Relation, Table } from "../src/core/model.ts";
import { emptyModel } from "../src/core/model.ts";

export function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS: [string, string, Partial<Column>][] = [
  ["name", "名称", { type: "text", notNull: true }],
  ["code", "管理コード", { type: "varchar(20)", notNull: true }],
  ["amount", "金額", { domain: "金額", notNull: true, default: "0" }],
  ["note", "備考", { type: "text", comment: "画面には表示しない" }],
  ["is_active", "有効フラグ", { type: "boolean", notNull: true, default: "true" }],
  ["created_at", "作成日時", { type: "timestamptz", notNull: true, default: "now()" }],
  ["due_on", "期限日", { type: "date" }],
];

/** 1 テーブルは平均 15 カラム、外部キーは平均 1.5 本 */
export function generateModel(tableCount: number, seed = 1): Model {
  const rand = random(seed);
  const relations: Relation[] = [];
  const tables: Table[] = [];
  const model = emptyModel(`generated_${tableCount}`);
  const perRow = Math.ceil(Math.sqrt(tableCount));

  for (let i = 0; i < tableCount; i++) {
    const name = `table_${String(i).padStart(5, "0")}`;
    const columns: Column[] = [
      { name: "id", logicalName: "ID", type: "bigint", notNull: true, identity: "always" },
    ];
    const indexes: Table["indexes"] = [];
    const parents = i === 0 ? 0 : Math.floor(rand() * 4);
    for (let p = 0; p < parents; p++) {
      const parent = tables[Math.floor(rand() * i)] as Table;
      const column = `ref_${p + 1}_id`;
      columns.push({
        name: column,
        logicalName: `参照${p + 1}`,
        type: "bigint",
        notNull: rand() < 0.7 || undefined,
      });
      indexes.push({ name: `${name}_${column}_idx`, columns: [{ name: column }] });
      relations.push({
        name: `${name}_${column}_fkey`,
        parent: { table: parent.name, columns: ["id"] },
        child: { table: name, columns: [column] },
        childCardinality: "0..n",
        ...(rand() < 0.3 ? { onDelete: "cascade" as const } : {}),
      });
    }
    const extra = 8 + Math.floor(rand() * 10);
    for (let c = 0; c < extra; c++) {
      const [base, logical, rest] = KINDS[c % KINDS.length] as (typeof KINDS)[number];
      columns.push({ name: `${base}_${c}`, logicalName: `${logical}${c}`, ...rest });
    }
    tables.push({
      name,
      logicalName: `業務テーブル${i}`,
      columns,
      primaryKey: { columns: ["id"] },
      uniques: [{ name: `${name}_code_key`, columns: ["code_1"] }],
      ...(indexes.length > 0 ? { indexes } : {}),
    });
    model.layout[name] = { x: (i % perRow) * 340, y: Math.floor(i / perRow) * 520 };
  }
  return { ...model, domains: [{ name: "金額", type: "numeric(12,0)" }], tables, relations };
}

/** ビューを足す。3 つに 1 つは、ほかのビューも読む */
export function withViews(model: Model, count: number, seed = 1): Model {
  const rand = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
  const views: Model["views"] = [];
  const layout = { ...model.layout };
  for (let i = 0; i < count; i++) {
    const [a, b] = [pick(model.tables).name, i % 3 === 2 ? pick(views).name : pick(model.tables).name];
    const name = `view_${String(i).padStart(5, "0")}`;
    views.push({
      name,
      logicalName: `集計${i}`,
      sql: [
        `SELECT a.id, count(*) AS row_count`,
        `FROM ${a} a`,
        `JOIN ${b} b ON b.id = a.id`,
        "GROUP BY a.id",
      ],
      columns: [
        { name: "id", logicalName: "ID", type: "bigint" },
        { name: "row_count", logicalName: "件数", type: "bigint" },
      ],
    });
    layout[name] = { x: (i % 20) * 340, y: -200 - Math.floor(i / 20) * 160 };
  }
  return { ...model, views, layout };
}
