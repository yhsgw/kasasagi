// 既存の PostgreSQL の定義を読む。読み取り専用で、カタログだけを見る(テーブルのデータは読まない)。
import pg from "pg";
import { castKey, type Facts, type Fallout, type Link, type Use } from "../../core/alter/facts.ts";
import type { NoteCode } from "../../core/dialects/notes.ts";
import type {
  Catalog,
  CatalogColumn,
  CatalogConstraint,
  CatalogIndex,
  CatalogOther,
  CatalogSequence,
  CatalogTable,
  CatalogTold,
  CatalogView,
} from "../../core/dialects/postgresql/catalog.ts";
import { canonicalType } from "../../core/dialects/postgresql/types.ts";
import { compare } from "../../core/model.ts";
import { type Message, message } from "../../i18n/message.ts";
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

/** TLS の指定。undefined なら、ライブラリが環境変数 PGSSLMODE に従う(なければ暗号化しない) */
async function tlsOptions({ tls, host }: ConnectionInput): Promise<pg.ClientConfig["ssl"]> {
  if (tls === "off") return false;
  if (tls === "encrypt") return { rejectUnauthorized: false };
  const verify = tls === "verify" || verifiesByDefault(host);
  if (!verify) {
    const mode = process.env.PGSSLMODE || "disable";
    // ライブラリは、知らない値を、暗号化しない指定として扱う。打ち間違いで平文にならないよう、ここで止める
    if (!/^(disable|allow|no-verify|prefer|require|verify-ca|verify-full)$/.test(mode)) {
      throw new ImportError(message("source.badSslMode"));
    }
    if (/^(disable|allow|no-verify)$/.test(mode)) return undefined;
  }
  const ca = await readAuthority(AUTHORITY);
  if (ca !== undefined) return { rejectUnauthorized: true, ca };
  return verify ? { rejectUnauthorized: true } : undefined;
}

/**
 * PGSSLMODE を省いていても(空文字も同じ)、PGSSLROOTCERT があれば、verify-full とみなす。
 * Unix ソケットは、libpq と同じく対象にしない。ほかの DB のための指定があっても、手元の DB につながるようにする。
 */
function verifiesByDefault(host: string | undefined): boolean {
  if (process.env.PGSSLMODE || !process.env[AUTHORITY]) return false;
  return !(host || process.env.PGHOST)?.startsWith("/");
}

export const readCatalog = (input: ConnectionInput, schema: string): Promise<Catalog> =>
  reading(input, async (client) => {
    const catalog = await query(client, schema);
    return { ...catalog, ...(await readTold(client, schema)) };
  });

/**
 * 変更用の SQL を作るときの読み方。定義と、それを使っているものを、同じ時点の内容で読む。
 * 知らせるだけの定義は、変更用の SQL に関わらないので読まない
 */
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
  // 環境変数の番号も、ここで確かめる。ライブラリに任せると、数でないときに、つながるのを待ち続ける
  const port = portNumber(input.port || process.env.PGPORT);
  const ssl = await tlsOptions(input);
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

function explain(error: unknown, host: string | undefined): Message {
  // 名前から複数のアドレスが見つかったときは、まとめたエラーになる
  const e = (error instanceof AggregateError ? error.errors[0] : error) as Error & { code?: string };
  const known: Record<string, Message> = {
    ECONNREFUSED: message("source.refused", { product: "PostgreSQL" }),
    "28P01": message("source.wrongPassword"),
    "3D000": message("source.noDatabase"),
  };
  if (e.code === "ECONNREFUSED" && process.env.KASASAGI_IN_CONTAINER && isLocal(host)) {
    return LOCAL_FROM_CONTAINER;
  }
  const reason = explainConnection(e.code, AUTHORITY) ?? (e.code && known[e.code]);
  if (reason) return reason;
  if (/password must be a string/i.test(e.message)) return message("source.passwordRequired");
  if (/timeout/i.test(e.message)) return message("source.timeout");
  if (/does not support SSL/i.test(e.message)) return message("source.noTls");
  return message("source.failed", { reason: e.message });
}

/** 拡張機能が作ったものは、利用者の設計ではないので除く */
const notFromExtension = (catalog: string, oid: string) =>
  `not exists (select from pg_depend e where e.classid = '${catalog}'::regclass and e.objid = ${oid} and e.deptype = 'e')`;

/** 一覧に出す順番。DB の照合順序によらず、いつも同じにする */
const OTHERS: readonly NoteCode[] = [
  "sequence",
  "other",
  "trigger",
  "rule",
  "externalTable",
  "statistics",
  "type",
  "policy",
  "routine",
];

/** ユーザーが作ったもの。初めからあるものの番号は、これより小さい */
const FIRST_OID = 16384;
/** 権限の一覧が、何も付けていないときと違うか */
const granted = (list: string, kind: string, owner: string) => `exists (
      (select from aclexplode(${list}) g where not exists (select from aclexplode(acldefault(${kind}, ${owner})) d
        where (d.grantor, d.grantee, d.privilege_type, d.is_grantable) = (g.grantor, g.grantee, g.privilege_type, g.is_grantable)))
      union all
      (select from aclexplode(acldefault(${kind}, ${owner})) d where not exists (select from aclexplode(${list}) g
        where (d.grantor, d.grantee, d.privilege_type, d.is_grantable) = (g.grantor, g.grantee, g.privilege_type, g.is_grantable))))`;
const TABLES = "c.relnamespace = $1 and c.relkind in ('r', 'p') and not c.relispartition";

/**
 * 知らせるだけの定義。種類ごとに、名前、説明、付いているテーブルかビューを返す。
 * 権限は、相手の名前を返さない。全文検索の辞書やパブリケーションなどの中身には、場所や値が書かれることがあるので、名前だけにする
 */
const TOLD: Partial<Record<NoteCode, string>> = {
  indexCollation: `select x.relname as name, pg_get_indexdef(x.oid) as detail, c.relname as "table"
       from pg_index i join pg_class x on x.oid = i.indexrelid join pg_class c on c.oid = i.indrelid
      where c.relnamespace = $1 and c.relkind in ('r', 'p', 'm') and not c.relispartition
        and exists (select from unnest(string_to_array(i.indkey::text, ' ')::int[],
                                       string_to_array(i.indcollation::text, ' ')::oid[]) as k (attnum, coll)
                      join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
                     where k.coll <> 0 and k.coll <> a.attcollation)`,
  notNullOption: `select c.relname || '.' || a.attname, 'NOT VALID', c.relname
       from pg_constraint k join pg_class c on c.oid = k.conrelid
       join pg_attribute a on a.attrelid = c.oid and a.attnum = k.conkey[1]
      where ${TABLES} and k.contype = 'n' and not k.convalidated`,
  rowSecurityOption: `select c.relname, 'FORCE ROW LEVEL SECURITY', c.relname
       from pg_class c where ${TABLES} and c.relforcerowsecurity`,
  triggerOption: `select c.relname || '.' || t.tgname,
            case t.tgenabled when 'D' then 'DISABLE' when 'R' then 'ENABLE REPLICA' else 'ENABLE ALWAYS' end, c.relname
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = $1 and not t.tgisinternal and t.tgparentid = 0 and t.tgenabled <> 'O'`,
  replicaIdentity: `select c.relname,
            case c.relreplident when 'f' then 'FULL' when 'n' then 'NOTHING'
                 else 'USING INDEX ' || coalesce((select quote_ident(x.relname) from pg_index i
                        join pg_class x on x.oid = i.indexrelid where i.indrelid = c.oid and i.indisreplident), '') end,
            c.relname
       from pg_class c where ${TABLES} and c.relreplident <> 'd'`,
  // カラムに付いたシーケンスは、そのテーブルのものとしてまとめる
  privileges: `select coalesce(o.relname, c.relname), '', case when c.relkind = 'S' then o.relname else c.relname end
       from pg_class c
       left join pg_depend d on c.relkind = 'S' and d.classid = 'pg_class'::regclass and d.objid = c.oid
                            and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i') and d.refobjsubid > 0
       left join pg_class o on o.oid = d.refobjid
      where c.relnamespace = $1 and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S') and not c.relispartition
        and ${notFromExtension("pg_class", "c.oid")} and c.relacl is not null
        and ${granted("c.relacl", `(case c.relkind when 'S' then 's' else 'r' end)::"char"`, "c.relowner")}
     union
     select c.relname || '.' || a.attname, '', c.relname
       from pg_attribute a join pg_class c on c.oid = a.attrelid
      where c.relnamespace = $1 and not c.relispartition and ${notFromExtension("pg_class", "c.oid")}
        and a.attnum > 0 and not a.attisdropped and cardinality(a.attacl) > 0
     union
     select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', '', null
       from pg_proc p
      where p.pronamespace = $1 and ${notFromExtension("pg_proc", "p.oid")} and p.proacl is not null
        and ${granted("p.proacl", `'f'::"char"`, "p.proowner")}`,
  defaultPrivileges: `select distinct case d.defaclobjtype when 'r' then 'TABLES' when 'S' then 'SEQUENCES'
              when 'f' then 'FUNCTIONS' when 'T' then 'TYPES' when 'n' then 'SCHEMAS' else 'LARGE OBJECTS' end, '', null
       from pg_default_acl d where d.defaclnamespace in (0, $1)`,
  // このスキーマで使っているかは調べない。関数の中身や演算子クラスで使っていると、つながりをたどりきれず、要るものを落とすため。
  // 版も出さない。CREATE EXTENSION には要らず、新しくしただけで別のものに見える
  extension: `select e.extname, '', null from pg_extension e where e.oid >= ${FIRST_OID} and e.extname <> 'plpgsql'`,
  collationDefinition: `select l.collname, '', null
       from pg_collation l where l.collnamespace = $1 and ${notFromExtension("pg_collation", "l.oid")}`,
  textSearch: `select f.cfgname, 'CONFIGURATION', null
       from pg_ts_config f where f.cfgnamespace = $1 and ${notFromExtension("pg_ts_config", "f.oid")}
     union all
     select f.dictname, 'DICTIONARY', null
       from pg_ts_dict f where f.dictnamespace = $1 and ${notFromExtension("pg_ts_dict", "f.oid")}
     union all
     select f.prsname, 'PARSER', null
       from pg_ts_parser f where f.prsnamespace = $1 and ${notFromExtension("pg_ts_parser", "f.oid")}
     union all
     select f.tmplname, 'TEMPLATE', null
       from pg_ts_template f where f.tmplnamespace = $1 and ${notFromExtension("pg_ts_template", "f.oid")}`,
  // 中身のないものは、ほかの演算子の相手として名前だけが作られたもの
  operator: `select o.oprname || '(' || concat_ws(', ', case when o.oprleft <> 0 then format_type(o.oprleft, null) end,
                                                  format_type(o.oprright, null)) || ')', '', null
       from pg_operator o
      where o.oprnamespace = $1 and o.oprcode <> 0 and ${notFromExtension("pg_operator", "o.oid")}`,
  // スキーマに入らないので、型か関数のどれかがこのスキーマのものか、どれも初めからあるものだけにする
  cast: `select format_type(k.castsource, null) || ' AS ' || format_type(k.casttarget, null), '', null
       from pg_cast k
       join pg_type a on a.oid = k.castsource
       join pg_type b on b.oid = k.casttarget
       left join pg_proc p on p.oid = k.castfunc
      where k.oid >= ${FIRST_OID} and ${notFromExtension("pg_cast", "k.oid")}
        and ($1 in (a.typnamespace, b.typnamespace, p.pronamespace)
          or (a.typnamespace, b.typnamespace, coalesce(p.pronamespace, a.typnamespace))
           = ('pg_catalog'::regnamespace, 'pg_catalog'::regnamespace, 'pg_catalog'::regnamespace))`,
  eventTrigger: `select g.evtname, '', null
       from pg_event_trigger g where ${notFromExtension("pg_event_trigger", "g.oid")}`,
  publication: `select b.pubname, '', null
       from pg_publication b
      where b.puballtables or coalesce(to_jsonb(b) ->> 'puballsequences', 'false') = 'true'
         or exists (select from pg_publication_namespace s where s.pnpubid = b.oid and s.pnnspid = $1)
         or exists (select from pg_publication_rel l join pg_class c on c.oid = l.prrelid
                     where l.prpubid = b.oid and c.relnamespace = $1)`,
};
const TOLD_CODES = Object.keys(TOLD) as NoteCode[];

/**
 * 知らせるだけの定義を読む。ここで断られても、取り込みは続ける。
 * ふだんは 1 回で読み、断られたときだけ、どの種類が読めないかを 1 つずつ確かめる
 */
async function readTold(client: pg.Client, schema: string): Promise<Pick<Catalog, "told" | "unread">> {
  const attempt = async (codes: readonly NoteCode[], seconds: number): Promise<CatalogTold[] | undefined> => {
    const sql = codes.map(
      (code) => `select '${code}' as code, t.name::text, t.detail::text, t."table"::text
                   from target n, lateral (${TOLD[code]?.replaceAll("$1", "n.oid")}) as t (name, detail, "table")`,
    );
    await client.query("SAVEPOINT told");
    try {
      // 時間がかかりすぎるときは、DB の側で止める。こちらで待つのをやめるだけだと、次の問い合わせを流せない
      // DB や利用者に、もっと短い上限が決めてあれば、延ばさない。0 は上限なし
      await client.query(
        `select set_config(name, least(nullif(setting::int, 0), $1::int)::text, true)
           from pg_settings where name = 'statement_timeout'`,
        [seconds * 1000],
      );
      const { rows } = await client.query(
        `with target as (select oid from pg_namespace where nspname = $1)\n${sql.join("\nunion all\n")}`,
        [schema],
      );
      await client.query("RELEASE SAVEPOINT told");
      return rows;
    } catch {
      // 接続が切れたときは、ここで止まる
      await client.query("ROLLBACK TO SAVEPOINT told");
      return undefined;
    }
  };
  const sorted = (rows: CatalogTold[]) =>
    rows.sort((a, b) => TOLD_CODES.indexOf(a.code) - TOLD_CODES.indexOf(b.code) || compare(a.name, b.name));
  const all = await attempt(TOLD_CODES, 10);
  if (all) return { told: sorted(all), unread: [] };
  const [told, unread]: [CatalogTold[], NoteCode[]] = [[], []];
  for (const code of TOLD_CODES) {
    const found = await attempt([code], 2);
    if (found) told.push(...found);
    else unread.push(code);
  }
  return { told: sorted(told), unread };
}

const USES: readonly Fallout["kind"][] = [
  "check",
  "index",
  "sequence",
  "table",
  "default",
  "trigger",
  "publication",
  "view",
  "otherDefinition",
  "rule",
  "foreignKey",
  "statistics",
  "exclusion",
  "generatedColumn",
  "policy",
  "function",
];
/** 続けて並ぶ、同じ組のものの中を、種類の順にする。種類も同じものは、並びを変えない */
function byKind<T extends { kind: Fallout["kind"] }>(
  rows: readonly T[],
  groupOf: (row: T) => unknown[],
): T[] {
  return [...Map.groupBy(rows, (r) => JSON.stringify(groupOf(r))).values()].flatMap((group) =>
    group.sort((a, b) => USES.indexOf(a.kind) - USES.indexOf(b.kind)),
  );
}

async function query(client: pg.Client, schema: string): Promise<Catalog> {
  const rows = async <T>(sql: string, values: unknown[]): Promise<T[]> =>
    (await client.query(sql, values)).rows as T[];

  const [found] = await rows<{ oid: number }>("select oid from pg_namespace where nspname = $1", [schema]);
  if (!found) {
    const all = await rows<{ nspname: string }>(
      "select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by 1",
      [],
    );
    throw new ImportError(message("source.noSchema", { name: schema, names: all.map((s) => s.nspname) }));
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
              case when k.condeferrable then 'deferrable' end,
              case when k.contype = 'f' and k.confmatchtype = 'f' then 'matchFull' end,
              case when k.contype = 'f' and not k.convalidated then 'notValid' end,
              case when to_jsonb(k) ->> 'conenforced' = 'false' then 'notEnforced' end,
              case when to_jsonb(k) ->> 'conperiod' = 'true' then 'period' end,
              case when k.confdelsetcols is not null then 'deleteColumns' end,
              case when i.indnatts > i.indnkeyatts and k.contype in ('p', 'u') then 'include' end,
              case when i.indnullsnotdistinct and k.contype = 'u' then 'nullsNotDistinct' end,
              case when obj_description(k.oid, 'pg_constraint') is not null then 'constraintComment' end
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
              case when i.indnatts > i.indnkeyatts then 'include' end,
              case when i.indnullsnotdistinct then 'nullsNotDistinct' end,
              case when not i.indisvalid then 'invalid' end,
              case when c.reloptions is not null or c.reltablespace <> 0 then 'storage' end,
              case when exists (select from unnest(string_to_array(i.indoption::text, ' ')::int[]) x
                                 where x not in (0, 3)) then 'nullsOrder' end,
              case when obj_description(c.oid, 'pg_class') is not null then 'indexComment' end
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
    `select case c.relkind when 'f' then 'externalTable'
                           when 'S' then 'sequence' else 'other' end as code, c.relname as name, null as "table"
       from pg_class c
      where c.relnamespace = $1 and c.relkind not in ('r', 'p', 'v', 'm', 'i', 'I', 't', 'c')
        and ${notFromExtension("pg_class", "c.oid")}
        and not (c.relkind = 'S' and exists (select from pg_depend d where d.classid = 'pg_class'::regclass
                 and d.objid = c.oid and d.deptype in ('a', 'i') and d.refobjsubid > 0))
     union all
     select 'trigger', c.relname || '.' || t.tgname, c.relname
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = $1 and not t.tgisinternal and t.tgparentid = 0
     union all
     select 'policy', c.relname || '.' || p.polname, c.relname
       from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = $1
     union all
     select 'rule', c.relname || '.' || r.rulename, c.relname
       from pg_rewrite r join pg_class c on c.oid = r.ev_class
      where c.relnamespace = $1 and r.rulename <> '_RETURN'
     union all
     select 'routine', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', null
       from pg_proc p where p.pronamespace = $1 and ${notFromExtension("pg_proc", "p.oid")}
     union all
     select 'type', t.typname, null
       from pg_type t left join pg_class c on c.oid = t.typrelid
      where t.typnamespace = $1 and ${notFromExtension("pg_type", "t.oid")}
        and (t.typtype in ('e', 'r') or c.relkind = 'c')
     union all
     select 'statistics', s.stxname, c.relname
       from pg_statistic_ext s join pg_class c on c.oid = s.stxrelid where s.stxnamespace = $1
     order by 2`,
    ns,
  );

  return {
    schema,
    tables,
    columns,
    sequences,
    constraints,
    indexes,
    views,
    others: others.sort((a, b) => OTHERS.indexOf(a.code) - OTHERS.indexOf(b.code)),
  };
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

  const tables = await rows<{ name: string; linked: Link | null; replica: boolean; unlogged: boolean }>(
    `select c.relname as name, c.relreplident = 'i' as replica, c.relpersistence = 'u' as unlogged,
            case when c.relkind = 'p' or c.relispartition then 'partition'
                 when exists (select from pg_inherits i where c.oid in (i.inhrelid, i.inhparent))
                   then 'inheritance'
                 when c.reloftype <> 0 then 'typed'
                 when exists (select from pg_attribute a join pg_class u on u.oid = a.attrelid
                                join pg_type r on r.oid = c.reltype
                               where a.atttypid in (r.oid, r.typarray) and not a.attisdropped
                                 and u.relkind in ('r', 'p', 'm', 'f', 'c'))
                   then 'rowType' end as linked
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
              when 'pg_rewrite'::regclass then case when r.rulename = '_RETURN' then 'view' else 'rule' end
              when 'pg_policy'::regclass then 'policy'
              when 'pg_attrdef'::regclass then 'generatedColumn'
              when 'pg_constraint'::regclass then
                case k.contype when 'c' then 'check' when 'x' then 'exclusion'
                               when 'f' then 'foreignKey' else 'otherDefinition' end
              when 'pg_class'::regclass then case when o.relkind in ('i', 'I') then 'index' else 'otherDefinition' end
              when 'pg_statistic_ext'::regclass then 'statistics'
              when 'pg_proc'::regclass then 'function'
              when 'pg_publication_rel'::regclass then 'publication'
              else 'otherDefinition' end as kind,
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
     select t.relname, null, 'trigger', g.tgname
       from pg_trigger g join target t on t.oid = g.tgrelid where not g.tgisinternal
     order by 1, 4, 2`,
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
  const collatedIndexes = await rows<Facts["collatedIndexes"][number]>(
    `select c.relname as "table", a.attname as "column", x.relname as name
       from pg_index i join pg_class c on c.oid = i.indrelid join pg_class x on x.oid = i.indexrelid
       join pg_namespace n on n.oid = c.relnamespace
       cross join unnest(string_to_array(i.indkey::text, ' ')::int[], string_to_array(i.indcollation::text, ' ')::oid[])
         as k (attnum, coll)
       join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
      where n.nspname = $1 and k.attnum > 0 and k.coll <> 0 and k.coll <> a.attcollation`,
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
  const fallout = await readFallout(rows);
  const owners = await rows<{ name: string; table: string; column: string | null }>(
    `select i.relname as name, c.relname as "table", null as "column"
       from pg_index x join pg_class i on i.oid = x.indexrelid join pg_class c on c.oid = x.indrelid
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1
     union all
     select s.relname, c.relname, a.attname
       from pg_depend d join pg_class s on s.oid = d.objid and s.relkind = 'S'
       join pg_class c on c.oid = d.refobjid join pg_attribute a on a.attrelid = c.oid and a.attnum = d.refobjsubid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and s.relnamespace = n.oid and d.classid = 'pg_class'::regclass
        and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')`,
  );
  const constraints = await rows<{ table: string; name: string }>(
    `select c.relname as "table", k.conname as name
       from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1`,
  );
  const references = await rows<Facts["references"][number]>(
    `select c.relname as child, k.conname as name, p.relname as parent, i.relname as key
       from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_class p on p.oid = k.confrelid
       join pg_class i on i.oid = k.conindid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and p.relnamespace = n.oid and k.contype = 'f' and k.conparentid = 0`,
  );
  const privileges = await rows<{ table: string; column: string | null; secure: boolean; granted: boolean }>(
    `select c.relname as "table", null as "column", c.relrowsecurity as secure, c.relacl is not null as granted
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind in ('r', 'p') and (c.relrowsecurity or c.relacl is not null)
     union all
     select c.relname, a.attname, false, true
       from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind in ('r', 'p') and a.attacl is not null and not a.attisdropped`,
  );
  const casts = await rows<{ from: string; to: string; context: "i" | "a" | "e" }>(
    `select format_type(castsource, null) as "from", format_type(casttarget, null) as "to", castcontext as context
       from pg_cast where $1::text is not null`,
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
    uses: byKind(uses, (u) => [u.table]).map(({ column, ...u }) => ({
      ...u,
      ...(column === null ? {} : { column }),
    })),
    collatedIndexes,
    sequences,
    fallout,
    owners: new Map(owners.map(({ name, table, column }) => [name, at({ table, column })])),
    constraints: byTable(constraints),
    references,
    privileges: privileges.filter((p) => p.granted).map(({ table, column }) => at({ table, column })),
    rowSecurity: new Set(privileges.filter((p) => p.secure).map((p) => p.table)),
    casts: new Map(
      casts.map((c) => [
        castKey(canonicalType(c.from).replace(/\(1\)$/, ""), canonicalType(c.to).replace(/\(1\)$/, "")),
        c.context,
      ]),
    ),
  };
}

const at = ({ table, column }: { table: string; column: string | null }) => ({
  table,
  ...(column === null ? {} : { column }),
});

/**
 * テーブル、カラム、キーを消したときに、一緒に消えるものと、消せなくするもの。
 * PostgreSQL が CASCADE なしで消すときと同じ決まりで、pg_depend をたどる
 */
async function readFallout(rows: <T>(sql: string) => Promise<T[]>): Promise<Fallout[]> {
  const found = await rows<{
    table: string;
    column: string | null;
    key: string | null;
    fate: Fallout["fate"];
    kind: Fallout["kind"];
    name: string;
    owner: string | null;
  }>(
    `with recursive target as (
       select c.oid, c.relname, c.relnamespace from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relkind in ('r', 'p')
     ), root as (
       select t.relname as tab, null::name as col, null::name as key,
              'pg_class'::regclass::oid as classid, t.oid as objid, 0 as sub from target t
       union all
       select t.relname, a.attname, null, 'pg_class'::regclass, t.oid, a.attnum
         from target t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
       union all
       select t.relname, null, k.conname, 'pg_constraint'::regclass, k.oid, 0
         from target t join pg_constraint k on k.conrelid = t.oid and k.contype in ('p', 'u')
       union all
       select t.relname, null, i.relname, 'pg_class'::regclass, i.oid, 0
         from target t join pg_index x on x.indrelid = t.oid join pg_class i on i.oid = x.indexrelid
        where not exists (select from pg_constraint k where k.conindid = i.oid and k.contype in ('p', 'u', 'x'))
     ), gone as (
       select r.tab, r.col, r.key, r.classid, r.objid, r.sub from root r
       union
       select g.tab, g.col, g.key, d.classid, d.objid, d.objsubid
         from gone g join pg_depend d on d.refclassid = g.classid and d.refobjid = g.objid
                                     and (g.sub = 0 or d.refobjsubid = g.sub)
        where d.deptype in ('a', 'i', 'P', 'S', 'x')
     ), hit as (
       select g.tab, g.col, g.key, 'goes' as fate, g.classid, g.objid, g.sub from gone g
        where not exists (select from root r where r.tab = g.tab and r.col is not distinct from g.col
                            and r.key is not distinct from g.key and r.classid = g.classid
                            and r.objid = g.objid and r.sub = g.sub)
       union
       select g.tab, g.col, g.key, 'blocks', d.classid, d.objid, d.objsubid
         from gone g join pg_depend d on d.refclassid = g.classid and d.refobjid = g.objid
                                     and (g.sub = 0 or d.refobjsubid = g.sub)
        where d.deptype = 'n'
          and not exists (select from gone o where o.tab = g.tab and o.col is not distinct from g.col
                            and o.key is not distinct from g.key and o.classid = d.classid
                            and o.objid = d.objid and o.sub in (0, d.objsubid))
     )
     select h.tab as "table", h.col as "column", h.key, h.fate, x.kind, coalesce(x.name, '') as name, x.owner
       from hit h, lateral (
         select case when r.rulename = '_RETURN' then 'view' else 'rule' end as kind,
                case when r.rulename = '_RETURN' then v.relname else r.rulename end as name, null::name as owner
           from pg_rewrite r join pg_class v on v.oid = r.ev_class
          where h.classid = 'pg_rewrite'::regclass and r.oid = h.objid
         union all
         select case k.contype when 'c' then 'check' when 'x' then 'exclusion' when 'f' then 'foreignKey' else 'otherDefinition' end,
                k.conname, (select t.relname from target t where t.oid = k.conrelid)
           from pg_constraint k
          where h.classid = 'pg_constraint'::regclass and k.oid = h.objid
            and (h.fate = 'blocks' or k.contype in ('c', 'x'))
         union all
         select case when a.attgenerated <> '' then 'generatedColumn' else 'default' end,
                a.attname, (select t.relname from target t where t.oid = a.attrelid)
           from pg_attrdef e join pg_attribute a on a.attrelid = e.adrelid and a.attnum = e.adnum
          where h.classid = 'pg_attrdef'::regclass and e.oid = h.objid and h.fate = 'blocks'
         union all
         select 'trigger', g.tgname, null from pg_trigger g
          where h.classid = 'pg_trigger'::regclass and g.oid = h.objid and not g.tgisinternal
         union all
         select 'policy', p.polname, null from pg_policy p
          where h.classid = 'pg_policy'::regclass and p.oid = h.objid
         union all
         select 'statistics', s.stxname, null from pg_statistic_ext s
          where h.classid = 'pg_statistic_ext'::regclass and s.oid = h.objid
         union all
         select 'publication', b.pubname, null from pg_publication_rel l join pg_publication b on b.oid = l.prpubid
          where h.classid = 'pg_publication_rel'::regclass and l.oid = h.objid
         union all
         select 'function', f.proname, null from pg_proc f where h.classid = 'pg_proc'::regclass and f.oid = h.objid
         union all
         select case c.relkind when 'S' then 'sequence' when 'i' then 'index' when 'I' then 'index'
                               when 'r' then 'table' when 'p' then 'table' else 'otherDefinition' end,
                c.relname, null
           from pg_class c
          where h.classid = 'pg_class'::regclass and c.oid = h.objid and c.relnamespace <> 'pg_toast'::regnamespace
            -- 主キーなどのインデックスは制約の一部で、型の一部のものは、その型と一緒に出る
            and not (c.relkind in ('i', 'I') and exists (select from pg_constraint k where k.conindid = c.oid
                                                            and k.conrelid = (select indrelid from pg_index where indexrelid = c.oid)))
         union all
         select 'otherDefinition', (pg_identify_object(h.classid, h.objid, h.sub)).identity, null
          where h.fate = 'blocks' and h.classid not in (select unnest(array['pg_rewrite', 'pg_constraint', 'pg_attrdef',
                  'pg_trigger', 'pg_policy', 'pg_statistic_ext', 'pg_publication_rel', 'pg_proc', 'pg_class']::regclass[]))
       ) x
      order by 1, 2 nulls first, 3 nulls first, 4, 6`,
  );
  return byKind(found, (f) => [f.table, f.column, f.key, f.fate]).map(({ column, key, owner, ...f }) => ({
    ...f,
    ...(column === null ? {} : { column }),
    ...(key === null ? {} : { key }),
    ...(owner === null ? {} : { owner }),
  }));
}

type Rows = <T>(sql: string, values: unknown[]) => Promise<T[]>;

async function readViews(rows: Rows, schema: string, ns: number[]): Promise<CatalogView[]> {
  const views = await rows<Omit<CatalogView, "definition">>(
    `select c.oid, c.relname as name, c.relkind = 'm' as materialized, c.relispopulated as populated,
            coalesce(m.amname, '') as "accessMethod",
            obj_description(c.oid, 'pg_class') as comment, c.reloptions as options,
            array_remove(array[
              case when c.reltablespace <> 0 then 'tablespace' end,
              case when c.relkind = 'm' and m.amname <> 'heap' then 'accessMethod' end,
              case when exists (select from pg_attribute a join pg_type t on t.oid = a.atttypid
                                 where a.attrelid = c.oid and a.attnum > 0 and c.relkind = 'm'
                                   and (coalesce(a.attstattarget, -1) >= 0
                                        -- 版によっては、サーバーが自分の印も入れる
                                        or exists (select from unnest(a.attoptions) o where o like 'n_distinct%')
                                        or a.attcompression <> '' or a.attstorage <> t.typstorage))
                   then 'columnStorage' end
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
