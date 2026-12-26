// 既存の PostgreSQL の定義を読む。読み取り専用で、カタログだけを見る(テーブルのデータは読まない)。
import pg from "pg";
import type { Facts, Use } from "../../core/alter/facts.ts";
import type {
  Catalog,
  CatalogColumn,
  CatalogConstraint,
  CatalogIndex,
  CatalogOther,
  CatalogSequence,
  CatalogTable,
  CatalogView,
} from "../../core/dialects/postgresql/catalog.ts";
import {
  type ConnectionInput,
  explainConnection,
  ImportError,
  isLocal,
  LOCAL_FROM_CONTAINER,
  portNumber,
  readAuthority,
} from "./connection.ts";

const AUTHORITY = "PGSSLROOTCERT";

/** TLS の指定。undefined なら、環境変数 PGSSLMODE に従う(なければ暗号化しない) */
async function tlsOptions(tls: ConnectionInput["tls"]): Promise<pg.ClientConfig["ssl"]> {
  if (tls === "off") return false;
  if (tls === "encrypt") return { rejectUnauthorized: false };
  const byMode = /^(prefer|require|verify-ca|verify-full)$/.test(process.env.PGSSLMODE ?? "");
  if (tls !== "verify" && !byMode) return undefined;
  const ca = await readAuthority(AUTHORITY);
  if (ca !== undefined) return { rejectUnauthorized: true, ca };
  return tls === "verify" ? { rejectUnauthorized: true } : undefined;
}

export const readCatalog = (input: ConnectionInput, schema: string): Promise<Catalog> =>
  reading(input, (client) => query(client, schema));

/** 変更用の SQL を作るときの読み方。定義と、それを使っているものを、同じ時点の内容で読む */
export const readForAlter = (
  input: ConnectionInput,
  schema: string,
): Promise<{ catalog: Catalog; facts: Facts }> =>
  reading(input, async (client) => ({
    catalog: await query(client, schema),
    facts: await readFacts(client, schema),
  }));

/** 空の項目は、PG* 環境変数、~/.pgpass、PostgreSQL の既定値の順に補う */
async function reading<T>(input: ConnectionInput, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const port = portNumber(input.port);
  const ssl = await tlsOptions(input.tls);
  const client = new pg.Client({
    ...(input.host ? { host: input.host } : {}),
    ...(port === undefined ? {} : { port }),
    ...(input.database ? { database: input.database } : {}),
    ...(input.user ? { user: input.user } : {}),
    ...(input.password ? { password: input.password } : {}),
    ...(ssl === undefined ? {} : { ssl }),
    connectionTimeoutMillis: 10_000,
    query_timeout: 60_000,
    application_name: "kasasagi",
  });
  // 接続が途中で切れたときの通知。失敗そのものは、実行中の処理から伝わる
  client.on("error", () => undefined);
  try {
    await client.connect();
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    // 型や式の中の名前を、必ずスキーマつきで出力させる
    await client.query("SET LOCAL search_path = ''");
    const found = await run(client);
    await client.query("COMMIT");
    return found;
  } catch (e) {
    throw e instanceof ImportError ? e : new ImportError(explain(e, input.host || process.env.PGHOST));
  } finally {
    await client.end().catch(() => undefined);
  }
}

function explain(error: unknown, host: string | undefined): string {
  // 名前から複数のアドレスが見つかったときは、まとめたエラーになる
  const e = (error instanceof AggregateError ? error.errors[0] : error) as Error & { code?: string };
  const known: Record<string, string> = {
    ECONNREFUSED: "接続を断られました。ホスト名とポート番号、PostgreSQL が動いているかを確認してください",
    "28P01": "ユーザー名かパスワードが違います",
    "3D000": "データベースがありません",
  };
  if (e.code === "ECONNREFUSED" && process.env.KASASAGI_IN_CONTAINER && isLocal(host)) {
    return LOCAL_FROM_CONTAINER;
  }
  const reason = explainConnection(e.code, AUTHORITY) ?? (e.code && known[e.code]);
  if (reason) return reason;
  if (/password must be a string/i.test(e.message)) return "パスワードが必要です";
  if (/timeout/i.test(e.message)) return "時間内に終わりませんでした";
  if (/does not support SSL/i.test(e.message)) return "サーバーが暗号化(TLS)に対応していません";
  return `取り込めませんでした: ${e.message}`;
}

/** 拡張機能が作ったものは、利用者の設計ではないので除く */
const notFromExtension = (catalog: string, oid: string) =>
  `not exists (select from pg_depend e where e.classid = '${catalog}'::regclass and e.objid = ${oid} and e.deptype = 'e')`;

async function query(client: pg.Client, schema: string): Promise<Catalog> {
  const rows = async <T>(sql: string, values: unknown[]): Promise<T[]> =>
    (await client.query(sql, values)).rows as T[];

  const [found] = await rows<{ oid: number }>("select oid from pg_namespace where nspname = $1", [schema]);
  if (!found) {
    const all = await rows<{ nspname: string }>(
      "select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by 1",
      [],
    );
    throw new ImportError(
      `スキーマ「${schema}」がありません。あるのは: ${all.map((s) => s.nspname).join("、")}`,
    );
  }
  const ns = [found.oid];

  const tables = await rows<CatalogTable>(
    `select c.oid, c.relname as name, c.relkind as kind, c.relispartition as "isPartition",
            c.relpersistence = 'u' as unlogged, c.relrowsecurity as "rowSecurity",
            (c.reltablespace <> 0 or c.reloptions is not null) as storage,
            not c.relispartition and exists (select from pg_inherits i where i.inhrelid = c.oid) as inherits,
            obj_description(c.oid, 'pg_class') as comment
       from pg_class c
      where c.relnamespace = $1 and c.relkind in ('r', 'p') and ${notFromExtension("pg_class", "c.oid")}
      order by c.relname`,
    ns,
  );

  const columns = await rows<CatalogColumn>(
    `select a.attrelid as "table", a.attnum as number, a.attname as name,
            format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as "notNull",
            a.attidentity as identity, a.attgenerated as generated,
            pg_get_expr(d.adbin, d.adrelid) as "default", col_description(a.attrelid, a.attnum) as comment,
            a.attcollation <> t.typcollation as collated,
            case when t.typtype = 'd' then json_build_object(
              'name', case when t.typnamespace = $1 then t.typname else n.nspname || '.' || t.typname end,
              'type', format_type(t.typbasetype, t.typtypmod),
              'notNull', t.typnotnull,
              'default', t.typdefault,
              'checked', exists (select from pg_constraint k where k.contypid = t.oid and k.contype = 'c')
            ) end as domain
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid and c.relnamespace = $1 and c.relkind in ('r', 'p', 'v', 'm')
       join pg_type t on t.oid = a.atttypid
       join pg_namespace n on n.oid = t.typnamespace
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attnum > 0 and not a.attisdropped
      order by a.attrelid, a.attnum`,
    ns,
  );

  const sequences = await rows<CatalogSequence>(
    `select d.refobjid as "table", d.refobjsubid as "column",
            format('nextval(%L::regclass)', s.seqrelid::regclass::text) as nextval,
            not (s.seqstart = 1 and s.seqincrement = 1 and s.seqmin = 1 and s.seqcache = 1 and not s.seqcycle
                 and s.seqmax = case a.atttypid when 'int2'::regtype then 32767
                                                when 'int4'::regtype then 2147483647
                                                else 9223372036854775807 end) as customized
       from pg_depend d
       join pg_sequence s on s.seqrelid = d.objid
       join pg_class c on c.oid = d.refobjid and c.relnamespace = $1
       join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
      where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass
        and d.deptype in ('a', 'i') and d.refobjsubid > 0`,
    ns,
  );

  // 新しい版にしかない列は、行を JSON にしてから取り出し、古い版でも同じ文で動くようにする
  const constraints = await rows<CatalogConstraint>(
    `select k.conrelid as "table", k.conname as name, k.contype as type, k.conkey as columns,
            pg_get_constraintdef(k.oid) as definition,
            k.confrelid as "refTable", fn.nspname as "refSchema", f.relname as "refName", k.confkey as "refColumns",
            k.confdeltype as "onDelete", k.confupdtype as "onUpdate",
            array_remove(array[
              case when k.condeferrable then 'DEFERRABLE' end,
              case when k.contype = 'f' and k.confmatchtype = 'f' then 'MATCH FULL' end,
              case when k.contype = 'f' and not k.convalidated then 'NOT VALID' end,
              case when to_jsonb(k) ->> 'conenforced' = 'false' then 'NOT ENFORCED' end,
              case when to_jsonb(k) ->> 'conperiod' = 'true' then '期間の指定(WITHOUT OVERLAPS / PERIOD)' end,
              case when k.confdelsetcols is not null then 'ON DELETE の対象カラムの指定' end,
              case when i.indnatts > i.indnkeyatts and k.contype in ('p', 'u') then 'INCLUDE' end,
              case when i.indnullsnotdistinct and k.contype = 'u' then 'NULLS NOT DISTINCT' end,
              case when obj_description(k.oid, 'pg_constraint') is not null then '制約のコメント' end
            ], null) as extras
       from pg_constraint k
       join pg_class c on c.oid = k.conrelid and c.relnamespace = $1
       left join pg_index i on i.indexrelid = k.conindid
       left join pg_class f on f.oid = k.confrelid
       left join pg_namespace fn on fn.oid = f.relnamespace
      where k.conparentid = 0 and k.contype in ('p', 'u', 'f', 'c', 'x', 't')
      order by k.conname`,
    ns,
  );

  const indexes = await rows<CatalogIndex>(
    `select i.indrelid as "table", c.relname as name, m.amname as method, i.indisunique as "unique",
            (string_to_array(i.indkey::text, ' ')::int[])[1:i.indnkeyatts] as columns,
            string_to_array(i.indoption::text, ' ')::int[] as options,
            pg_get_indexdef(i.indexrelid) as definition,
            i.indexprs is not null as "hasExpression", i.indpred is not null as partial,
            not exists (select from unnest(string_to_array(i.indclass::text, ' ')::oid[]) x
                          join pg_opclass o on o.oid = x where not o.opcdefault) as "defaultOperators",
            array_remove(array[
              case when i.indnatts > i.indnkeyatts then 'INCLUDE' end,
              case when i.indnullsnotdistinct then 'NULLS NOT DISTINCT' end,
              case when not i.indisvalid then '無効な状態(INVALID)' end,
              case when c.reloptions is not null or c.reltablespace <> 0 then '表領域または格納パラメーター' end,
              case when exists (select from unnest(string_to_array(i.indoption::text, ' ')::int[]) x
                                 where x not in (0, 3)) then 'NULLS FIRST / LAST' end,
              case when obj_description(c.oid, 'pg_class') is not null then 'インデックスのコメント' end
            ], null) as extras
       from pg_index i
       join pg_class c on c.oid = i.indexrelid and c.relnamespace = $1
       join pg_am m on m.oid = c.relam
      where not exists (select from pg_constraint k where k.conindid = i.indexrelid and k.contype in ('p', 'u', 'x'))
      order by c.relname`,
    ns,
  );

  const views = await readViews(rows, schema, ns);

  const others = await rows<CatalogOther>(
    `select case c.relkind when 'f' then '外部テーブル'
                           when 'S' then 'シーケンス' else 'その他のオブジェクト' end as kind, c.relname as name
       from pg_class c
      where c.relnamespace = $1 and c.relkind not in ('r', 'p', 'v', 'm', 'i', 'I', 't', 'c')
        and ${notFromExtension("pg_class", "c.oid")}
        and not (c.relkind = 'S' and exists (select from pg_depend d where d.classid = 'pg_class'::regclass
                 and d.objid = c.oid and d.deptype in ('a', 'i') and d.refobjsubid > 0))
     union all
     select 'トリガー', c.relname || '.' || t.tgname
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = $1 and not t.tgisinternal and t.tgparentid = 0
     union all
     select '行レベルセキュリティのポリシー', c.relname || '.' || p.polname
       from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = $1
     union all
     select 'ルール', c.relname || '.' || r.rulename
       from pg_rewrite r join pg_class c on c.oid = r.ev_class
      where c.relnamespace = $1 and r.rulename <> '_RETURN'
     union all
     select '関数・プロシージャ', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
       from pg_proc p where p.pronamespace = $1 and ${notFromExtension("pg_proc", "p.oid")}
     union all
     select '独自の型', t.typname
       from pg_type t left join pg_class c on c.oid = t.typrelid
      where t.typnamespace = $1 and ${notFromExtension("pg_type", "t.oid")}
        and (t.typtype in ('e', 'r') or c.relkind = 'c')
     union all
     select '拡張統計情報', s.stxname from pg_statistic_ext s where s.stxnamespace = $1
     order by 1, 2`,
    ns,
  );

  return { schema, tables, columns, sequences, constraints, indexes, views, others };
}

async function readFacts(client: pg.Client, schema: string): Promise<Facts> {
  const rows = async <T>(sql: string): Promise<T[]> => (await client.query(sql, [schema])).rows as T[];

  // 配列の型の名前は、重なると PostgreSQL が自動で変える
  const names = await rows<{ name: string }>(
    `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1
     union
     select t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = $1 and not exists (select from pg_type e where e.typarray = t.oid)`,
  );

  const tables = await rows<{ name: string; linked: string | null; replica: boolean; unlogged: boolean }>(
    `select c.relname as name, c.relreplident = 'i' as replica, c.relpersistence = 'u' as unlogged,
            case when c.relkind = 'p' or c.relispartition then 'パーティションに分けたテーブルです'
                 when exists (select from pg_inherits i where c.oid in (i.inhrelid, i.inhparent))
                   then '継承で、ほかのテーブルとつながっています'
                 when c.reloftype <> 0 then '型から作ったテーブルです'
                 when exists (select from pg_attribute a join pg_class u on u.oid = a.attrelid
                                join pg_type r on r.oid = c.reltype
                               where a.atttypid in (r.oid, r.typarray) and not a.attisdropped
                                 and u.relkind in ('r', 'p', 'm', 'f', 'c'))
                   then 'このテーブルの行の型を、ほかで使っています' end as linked
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind in ('r', 'p')`,
  );

  // 単純なインデックス、主キー、ユニーク制約、同じスキーマの外部キーは、型を変えても PostgreSQL が作り直す。
  // それ以外は、知らない種類のものも含めて、すべて「使っているもの」として返す
  const uses = await rows<{ table: string; column: string | null; kind: Use["kind"]; name: string }>(
    `with target as (
       select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relkind in ('r', 'p')
     ), used as (
       select distinct t.relname, a.attname, d.classid, d.objid, d.refobjid, d.refobjsubid
         from pg_depend d
         join target t on t.oid = d.refobjid
         left join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid and d.refobjsubid > 0
        where d.refclassid = 'pg_class'::regclass
          and (d.refobjsubid > 0 or (d.deptype = 'n' and d.classid not in
                 ('pg_constraint'::regclass, 'pg_class'::regclass, 'pg_type'::regclass)))
     )
     select u.relname as "table", u.attname as "column",
            case u.classid
              when 'pg_rewrite'::regclass then case when r.rulename = '_RETURN' then 'ビュー' else 'ルール' end
              when 'pg_policy'::regclass then '行レベルセキュリティのポリシー'
              when 'pg_attrdef'::regclass then '生成列'
              when 'pg_constraint'::regclass then
                case k.contype when 'c' then 'CHECK 制約' when 'x' then '排他制約'
                               when 'f' then '外部キー' else 'ほかの定義' end
              when 'pg_class'::regclass then case when o.relkind in ('i', 'I') then 'インデックス' else 'ほかの定義' end
              when 'pg_statistic_ext'::regclass then '拡張統計情報'
              when 'pg_proc'::regclass then '関数'
              when 'pg_publication_rel'::regclass then 'パブリケーション'
              else 'ほかの定義' end as kind,
            coalesce(v.relname, p.polname, g.attname, k.conname, o.relname, s.stxname, f.proname, b.pubname, '')
              as name
       from used u
       left join pg_rewrite r on u.classid = 'pg_rewrite'::regclass and r.oid = u.objid
       left join pg_class v on v.oid = r.ev_class
       left join pg_policy p on u.classid = 'pg_policy'::regclass and p.oid = u.objid
       left join pg_attrdef e on u.classid = 'pg_attrdef'::regclass and e.oid = u.objid
       left join pg_attribute g on g.attrelid = e.adrelid and g.attnum = e.adnum
       left join pg_constraint k on u.classid = 'pg_constraint'::regclass and k.oid = u.objid
       left join pg_class o on u.classid = 'pg_class'::regclass and o.oid = u.objid
       left join pg_index i on i.indexrelid = o.oid
       left join pg_am m on m.oid = o.relam
       left join pg_statistic_ext s on u.classid = 'pg_statistic_ext'::regclass and s.oid = u.objid
       left join pg_proc f on u.classid = 'pg_proc'::regclass and f.oid = u.objid
       left join pg_publication_rel l on u.classid = 'pg_publication_rel'::regclass and l.oid = u.objid
       left join pg_publication b on b.oid = l.prpubid
      where u.classid <> 'pg_trigger'::regclass
        and not (u.classid = 'pg_attrdef'::regclass and e.adrelid = u.refobjid and e.adnum = u.refobjsubid)
        and not (u.classid = 'pg_constraint'::regclass and k.contype in ('p', 'u', 'n'))
        and not (u.classid = 'pg_constraint'::regclass and k.contype = 'f' and k.convalidated
                 and coalesce(to_jsonb(k) ->> 'conenforced', 'true') = 'true'
                 and k.conrelid in (select oid from target) and k.confrelid in (select oid from target))
        and not (u.classid = 'pg_class'::regclass and o.relkind = 'S')
        and not (u.classid = 'pg_class'::regclass and o.relkind in ('i', 'I') and m.amname = 'btree'
                 and i.indexprs is null and i.indpred is null
                 and not exists (select from unnest(string_to_array(i.indclass::text, ' ')::oid[]) x
                                   join pg_opclass q on q.oid = x where not q.opcdefault))
     union all
     -- トリガーの関数の中身は読めないので、どのカラムを使うかは分からない
     select t.relname, null, 'トリガー', g.tgname
       from pg_trigger g join target t on t.oid = g.tgrelid where not g.tgisinternal
     order by 1, 3, 4, 2`,
  );

  const keys = await rows<{ table: string; name: string }>(
    `select c.relname as "table", x.relname as name
       from pg_index i join pg_class c on c.oid = i.indrelid join pg_class x on x.oid = i.indexrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and i.indisunique
        and (not i.indimmediate or not i.indisvalid or i.indpred is not null or i.indexprs is not null
             or exists (select from pg_constraint k where k.conindid = i.indexrelid
                         and (k.contype = 'x' or to_jsonb(k) ->> 'conperiod' = 'true')))`,
  );
  const loose = await rows<{ table: string; name: string }>(
    `select c.relname as "table", a.attname as name
       from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_collation l on l.oid = a.attcollation
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
        and to_jsonb(l) ->> 'collisdeterministic' = 'false'`,
  );
  const sequences = await rows<{ table: string; column: string; sequence: string }>(
    `select c.relname as "table", a.attname as "column", format('%I.%I', q.nspname, s.relname) as sequence
       from pg_depend d
       join pg_class s on s.oid = d.objid and s.relkind = 'S'
       join pg_namespace q on q.oid = s.relnamespace
       join pg_class c on c.oid = d.refobjid
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum = d.refobjsubid
      where n.nspname = $1 and d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass
        and d.deptype = 'a' and a.attidentity = ''`,
  );
  const byTable = (items: readonly { table: string; name: string }[]) => {
    const found = new Map<string, Set<string>>();
    for (const i of items) found.set(i.table, (found.get(i.table) ?? new Set()).add(i.name));
    return found;
  };
  return {
    names: new Set(names.map((n) => n.name)),
    linked: new Map(tables.flatMap((t) => (t.linked === null ? [] : [[t.name, t.linked] as const]))),
    replicaIndex: new Set(tables.filter((t) => t.replica).map((t) => t.name)),
    unusableKeys: byTable(keys),
    unlogged: new Set(tables.filter((t) => t.unlogged).map((t) => t.name)),
    looseCollations: byTable(loose),
    uses: uses.map(({ column, ...u }) => ({ ...u, ...(column === null ? {} : { column }) })),
    sequences,
  };
}

type Rows = <T>(sql: string, values: unknown[]) => Promise<T[]>;

async function readViews(rows: Rows, schema: string, ns: number[]): Promise<CatalogView[]> {
  const views = await rows<Omit<CatalogView, "definition">>(
    `select c.oid, c.relname as name, c.relkind = 'm' as materialized, c.relispopulated as populated,
            obj_description(c.oid, 'pg_class') as comment, c.reloptions as options,
            array_remove(array[
              case when c.reltablespace <> 0 then '表領域' end,
              case when c.relkind = 'm' and m.amname <> 'heap' then 'アクセスメソッド ' || m.amname end,
              case when exists (select from pg_attribute a join pg_type t on t.oid = a.atttypid
                                 where a.attrelid = c.oid and a.attnum > 0 and c.relkind = 'm'
                                   and (coalesce(a.attstattarget, -1) >= 0
                                        -- 版によっては、サーバーが自分の印も入れる
                                        or exists (select from unnest(a.attoptions) o where o like 'n_distinct%')
                                        or a.attcompression <> '' or a.attstorage <> t.typstorage))
                   then 'カラムの統計か格納の指定' end
            ], null) as extras
       from pg_class c
       left join pg_am m on m.oid = c.relam
      where c.relnamespace = $1 and c.relkind in ('v', 'm') and ${notFromExtension("pg_class", "c.oid")}
      order by c.relname`,
    ns,
  );
  if (views.length === 0) return [];
  // 取り込むスキーマの名前だけを、SELECT 文から省かせる。この間は、スキーマの中に作られた関数や
  // 演算子を呼ばないように、名前をすべて pg_catalog のものに決めておく
  await rows("select pg_catalog.set_config('search_path', pg_catalog.quote_ident($1), true)", [schema]);
  const definitions = await rows<{ oid: number; definition: string }>(
    `select c.oid, pg_catalog.pg_get_viewdef(c.oid) as definition
       from pg_catalog.pg_class c where c.oid operator(pg_catalog.=) any($1::pg_catalog.oid[])`,
    [views.map((v) => v.oid)],
  );
  await rows("select pg_catalog.set_config('search_path', '', true)", []);
  const byOid = new Map(definitions.map((d) => [d.oid, d.definition]));
  return views.map((v) => ({ ...v, definition: byOid.get(v.oid) ?? "" }));
}
