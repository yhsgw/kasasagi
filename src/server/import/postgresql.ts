// 既存の PostgreSQL の定義を読む。読み取り専用で、カタログだけを見る(テーブルのデータは読まない)。
import pg from "pg";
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

/** 空の項目は、PG* 環境変数、~/.pgpass、PostgreSQL の既定値の順に補う */
export async function readCatalog(input: ConnectionInput, schema: string): Promise<Catalog> {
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
    const catalog = await query(client, schema);
    await client.query("COMMIT");
    return catalog;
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
