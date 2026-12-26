// DB を変える SQL のテストで使う。データと、図にできない定義のある PostgreSQL を作り、変わっていないかを調べる。
import type pg from "pg";
import { isConstant, isKnownCall } from "../src/core/alter/values.ts";
import { ident } from "../src/core/dialects/postgresql/ddl.ts";
import { compare, type Model, relationKey, resolveType, type Table } from "../src/core/model.ts";

type Rand = () => number;
const TYPES = /^(smallint|integer|bigint|numeric|real|double precision|serial|bigserial|smallserial)/;

/** 行の番号だけで決まる値。どのテーブルでも同じなので、外部キーが必ず合う */
function valueIn(type: string, row: number): string {
  if (TYPES.test(type)) return String(row);
  if (/^(date|time)/.test(type)) return `2020-01-0${row} 10:00:00`;
  if (type === "boolean") return row === 1 ? "true" : "false";
  if (type === "uuid") return `00000000-0000-4000-8000-00000000000${row}`;
  if (/^jsonb?$/.test(type)) return `{"n": ${row}}`;
  return type.endsWith("[]") ? `{${row}}` : String(row);
}

/** どのテーブルにも 2 行を入れる。3 行めは、空にできるカラムを空にし、制約で入らなければ、あきらめる */
export async function fill(db: pg.Client, model: Model): Promise<void> {
  // 互いに参照するテーブルにも入れられるように、入れる間だけ、外部キーを確かめない。値は必ず合う
  await db.query("set session_replication_role = replica");
  for (const t of model.tables) {
    if (t.columns.length === 0) continue;
    const names = t.columns.map((c) => ident(c.name)).join(", ");
    const values = (row: number) =>
      t.columns.map((c) => {
        const required = c.notNull || t.primaryKey?.columns.includes(c.name);
        if (row === 3 && !required) return null;
        // 親には 3 行めがないことがあるので、空にできない外部キーは、1 行めを参照する
        const refers = model.relations.some(
          (r) => r.child.table === t.name && r.child.columns.includes(c.name),
        );
        return valueIn(resolveType(model, c), row === 3 && refers ? 1 : row);
      });
    const sql = `insert into ${ident(t.name)} (${names}) overriding system value values (${t.columns.map((_, i) => `$${i + 1}`).join(", ")})`;
    await db.query(sql, values(1));
    await db.query(sql, values(2));
    const isParent = model.relations.some((r) => r.parent.table === t.name);
    if (!isParent) await db.query(sql, values(3)).catch(() => undefined);
  }
  await db.query("set session_replication_role = origin");
}

/** モデルに出ない定義を、でたらめに足す。流したあとも、同じ定義で残るはずのもの */
export async function decorate(db: pg.Client, model: Model, rand: Rand): Promise<void> {
  await db.query("create function keep() returns trigger language plpgsql as 'begin return new; end'");
  for (const [i, t] of model.tables.entries()) {
    const c = t.columns[Math.floor(rand() * t.columns.length)];
    if (!c) continue;
    const [table, column] = [ident(t.name), ident(c.name)];
    const extras = [
      `alter table ${table} add constraint keep_check_${i} check (${column} is not null or ${column} is null)`,
      `create trigger keep_trigger_${i} before update on ${table} for each row execute function keep()`,
      `create index keep_index_${i} on ${table} (${column}) where ${column} is not null`,
      `create view keep_view_${i} as select ${column} as v from ${table}`,
      `create policy keep_policy_${i} on ${table} using (${column} is not null)`,
      `create statistics keep_stat_${i} on ${column}, (${column} is null) from ${table}`,
      `grant select (${column}) on ${table} to public`,
    ];
    for (const sql of extras) if (rand() < 0.12) await db.query(sql);
  }
}

const isNumber = (type: string) => /^(numeric|integer|bigint|smallint)/.test(type);

/** モデルより狭い DB にする。広げる変更、足す変更、必須を外す変更が、必ず混ざるようにする */
export function narrowed(model: Model, rand: Rand): Model {
  const narrower = (type: string): string => {
    if (type === "bigint") return rand() < 0.5 ? "integer" : "smallint";
    if (type === "integer") return "smallint";
    if (type === "text") return "varchar(30)";
    if (type === "varchar(20)") return "varchar(10)";
    return type.replace(
      /^numeric\((\d+),(\d+)\)$/,
      (_, p, s) => `numeric(${Math.max(Number(p) - 2, 3)},${s})`,
    );
  };
  // 外部キーでつながるカラムは、ほとんどで両側をそろえて狭くする
  const chosen = new Set<string>();
  const key = (table: string, column: string) => JSON.stringify([table, column]);
  for (const t of model.tables) for (const c of t.columns) if (rand() < 0.35) chosen.add(key(t.name, c.name));
  for (let changed = true; changed; ) {
    changed = false;
    for (const r of model.relations)
      r.child.columns.forEach((c, i) => {
        const ends = [key(r.child.table, c), key(r.parent.table, r.parent.columns[i] ?? "")];
        if (ends.some((e) => chosen.has(e)) && !ends.every((e) => chosen.has(e))) {
          for (const e of ends) chosen.add(e);
          changed = true;
        }
      });
  }
  const steps = new Map<string, string>();
  const tables = model.tables.map((t): Table => {
    const used = new Set([
      ...(t.primaryKey?.columns ?? []),
      ...(t.uniques ?? []).flatMap((u) => u.columns),
      ...(t.indexes ?? []).flatMap((i) => i.columns.map((c) => c.name)),
      ...model.relations.flatMap((r) =>
        [r.child, r.parent].filter((e) => e.table === t.name).flatMap((e) => e.columns),
      ),
      ...model.views.flatMap((v) => (v.sql.join("\n").includes(t.name) ? t.columns.map((c) => c.name) : [])),
    ]);
    return {
      ...t,
      indexes: (t.indexes ?? []).filter((i) => i.unique || rand() < 0.6),
      columns: t.columns
        .filter((c) => used.has(c.name) || rand() > 0.15)
        .map((c) => {
          const type = resolveType(model, c);
          if (!steps.has(type)) steps.set(type, narrower(type));
          const next = chosen.has(key(t.name, c.name)) ? (steps.get(type) as string) : type;
          const required = !c.notNull && rand() < 0.15;
          // 型だけを変えると、前の型のデフォルトが残ることがある。DB は、その表を作らせない
          const fits = c.default === undefined || isConstant(c.default, next) || isKnownCall(c.default, next);
          const other =
            rand() < 0.15 && c.identity === undefined && isNumber(type) ? "7" : fits ? c.default : undefined;
          return {
            ...c,
            domain: undefined,
            type: next,
            ...(required ? { notNull: true } : {}),
            default: other,
          };
        }),
    };
  });
  return { ...model, domains: [], tables };
}

/** 値を、でたらめに乱す。制約で入らない値は、あきらめる */
export async function roughen(db: pg.Client, model: Model, rand: Rand): Promise<void> {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
  for (const t of model.tables)
    for (const c of t.columns) {
      if (rand() > 0.25) continue;
      const type = resolveType(model, c);
      const value = isNumber(type)
        ? pick(["40000", "-5", "1.55", "0", "3000000000", "null"])
        : /^(text|varchar)/.test(type)
          ? pick([
              "'007'",
              "' 12'",
              "'1.50'",
              "'abc'",
              "'ab  '",
              "''",
              "repeat('あ', 1000)",
              "'12345678901'",
              "null",
            ])
          : /^time/.test(type)
            ? pick(["'2020-05-05 10:20:30.123456'", "'infinity'", "null"])
            : "null";
      const where = rand() < 0.3 ? "" : ` where ctid = (select min(ctid) from ${ident(t.name)})`;
      await db
        .query(`update ${ident(t.name)} set ${ident(c.name)} = ${value}${where}`)
        .catch(() => undefined);
    }
}

/** モデルのテーブルを、ひとつ欠けさせる。ビューが読むものと、参照されるものは残す */
export function withoutTable(model: Model, rand: Rand): Model {
  const free = model.tables.filter(
    (t) =>
      !model.relations.some((r) => r.parent.table === t.name && r.child.table !== t.name) &&
      !model.views.some((v) => v.sql.join("\n").includes(t.name)),
  );
  const gone = free[Math.floor(rand() * free.length)]?.name;
  if (gone === undefined || rand() < 0.5) return model;
  const lost = new Set(model.relations.filter((r) => r.child.table === gone).map(relationKey));
  return {
    ...model,
    tables: model.tables.filter((t) => t.name !== gone),
    relations: model.relations.filter((r) => !lost.has(relationKey(r))),
  };
}

/** 今あるカラムの値。型の名前が変わっても、値が同じなら同じ文字になる */
export async function dataOf(
  db: pg.Client,
  tables: readonly { name: string; columns: readonly { name: string }[] }[],
): Promise<Record<string, unknown[]>> {
  const found: Record<string, unknown[]> = {};
  for (const t of tables) {
    if (t.columns.length === 0) continue;
    const names = t.columns.map((c) => `${ident(c.name)}::text`).join(", ");
    const { rows } = await db.query({ text: `select ${names} from ${ident(t.name)}`, rowMode: "array" });
    found[t.name] = rows.map((r) => JSON.stringify(r)).sort(compare);
  }
  return found;
}

/**
 * モデルに出ないものを含む、すべての定義。1 行が 1 つ。
 * 変わってよいのは、選んだ変更に当たるものだけ。
 * pg_attver は除く。19.0 と 15.20 のサーバーが、ALTER TABLE のたびに自分で書く値で、人の書いた定義ではない
 */
export async function definitionsOf(db: pg.Client): Promise<Map<string, string>> {
  const { rows } = await db.query<{ name: string; body: string }>(`
    with s as (select oid from pg_namespace where nspname = 'public')
    select 'constraint ' || conrelid::regclass || ' ' || conname as name,
           concat_ws(' ', pg_get_constraintdef(k.oid), convalidated) as body
      from pg_constraint k, s where connamespace = s.oid and contype <> 'n'
    union all select 'index ' || c.relname, concat_ws(' ', pg_get_indexdef(c.oid), i.indisvalid, i.indisreplident)
      from pg_class c join pg_index i on i.indexrelid = c.oid, s where relnamespace = s.oid
    union all select 'view ' || relname, pg_get_viewdef(c.oid)
      from pg_class c, s where relnamespace = s.oid and relkind in ('v', 'm')
    union all select 'trigger ' || tgrelid::regclass || ' ' || tgname, concat_ws(' ', pg_get_triggerdef(oid), tgenabled)
      from pg_trigger where not tgisinternal
    union all select 'policy ' || tablename || ' ' || policyname, concat(cmd, qual, with_check, roles) from pg_policies
    union all select 'statistics ' || stxname, pg_get_statisticsobjdef(x.oid) from pg_statistic_ext x, s where stxnamespace = s.oid
    union all select 'table ' || relname, concat(relrowsecurity, relforcerowsecurity, relpersistence, reloptions, relacl,
                                               reltablespace, relreplident, obj_description(c.oid, 'pg_class'))
      from pg_class c, s where relnamespace = s.oid and relkind = 'r'
    union all select 'column ' || relname || '.' || attname,
                     concat_ws(' | ', attnotnull, attidentity, attgenerated, attcollation::regcollation, attacl,
                               attstorage, attcompression, attstattarget,
                               (select string_agg(o, ',') from unnest(attoptions) o where o not like 'pg_attver=%'),
                               pg_get_expr(adbin, adrelid),
                               col_description(c.oid, attnum))
      from pg_attribute a join pg_class c on c.oid = attrelid left join pg_attrdef on adrelid = c.oid and adnum = attnum, s
     where relnamespace = s.oid and relkind = 'r' and attnum > 0 and not attisdropped
    union all select 'sequence ' || sequencename, concat_ws(' ', start_value, min_value, increment_by, cycle, cache_size, last_value)
      from pg_sequences where schemaname = 'public'`);
  return new Map(rows.map((r) => [r.name, r.body]));
}
