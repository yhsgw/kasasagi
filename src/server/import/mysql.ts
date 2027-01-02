// 既存の MySQL と MariaDB の定義を読む。読み取り専用で、information_schema だけを見る(テーブルのデータは読まない)。
import { type Connection, type ConnectionOptions, createConnection } from "mysql2/promise";
import { type Definition, parseDefinition, type Source } from "../../core/dialects/mysql/catalog.ts";
import { type Message, message } from "../../i18n/message.ts";
import {
  type ConnectionInput,
  explainConnection,
  explainTls,
  ImportError,
  isLocal,
  LOCAL_FROM_CONTAINER,
  portNumber,
  readAuthority,
} from "./connection.ts";

const AUTHORITY = "MYSQL_SSL_CA";

async function tlsOptions(tls: ConnectionInput["tls"]): Promise<ConnectionOptions["ssl"]> {
  if (tls === "off") return undefined;
  if (tls !== "verify") return { rejectUnauthorized: false };
  const ca = await readAuthority(AUTHORITY);
  // verifyIdentity がないと、証明書の名前がホスト名と違っても接続してしまう
  return { rejectUnauthorized: true, verifyIdentity: true, ...(ca === undefined ? {} : { ca }) };
}

/** 空の項目は、環境変数、既定値の順に補う */
export async function readDefinition(
  source: Source,
  input: ConnectionInput,
  toldSeconds = 30,
): Promise<Definition> {
  const { env } = process;
  const host = input.host || env.MYSQL_HOST || "127.0.0.1";
  const database = input.database || env.MYSQL_DATABASE;
  const port = portNumber(input.port || env.MYSQL_TCP_PORT);
  const ssl = await tlsOptions(input.tls);
  let connection: Connection | undefined;
  try {
    connection = await createConnection({
      host,
      port: port ?? 3306,
      user: input.user || env.MYSQL_USER || "",
      password: input.password || env.MYSQL_PWD || "",
      ...(database ? { database } : {}),
      ...(ssl === undefined ? {} : { ssl }),
      // 平文でパスワードを送る方式は、相手の証明書を確かめたときだけ使う
      enableCleartextPlugin: input.tls === "verify",
      // サーバーからの求めで、ファイルを送ることがないようにする
      flags: ["-LOCAL_FILES"],
      charset: "utf8mb4",
      connectTimeout: 10_000,
      jsonStrings: true,
    });
    // 接続が途中で切れたときの通知。失敗そのものは、実行中の処理から伝わる
    connection.on("error", () => undefined);
    return await query(source, connection, database, toldSeconds);
  } catch (e) {
    throw e instanceof ImportError ? e : new ImportError(explain(e, host, source.product.label));
  } finally {
    await connection?.end().catch(() => undefined);
  }
}

async function query(
  source: Source,
  connection: Connection,
  database: string | undefined,
  toldSeconds: number,
): Promise<Definition> {
  const one = async (sql: string): Promise<unknown[]> => {
    const [rows] = await connection.query({ sql, rowsAsArray: true, timeout: 60_000 });
    return (rows as unknown[][]).map((row) => row[0]);
  };
  const [version] = await one("SELECT VERSION()");
  const { refused } = source.judgeVersion(String(version));
  if (refused) throw new ImportError(refused);
  await connection.query("SET SESSION TRANSACTION READ ONLY");
  if (!database) {
    const names = await one(
      "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') ORDER BY 1",
    );
    throw new ImportError(
      message("source.chooseDatabase", {
        names: names.length === 0 ? message("source.noNames") : names.map(String),
      }),
    );
  }
  let isPlain = false;
  const [text] = await withTold(source, connection, one, toldSeconds)
    .catch((e) => {
      // 知らせるだけの定義の項目を断る DB でも、取り込みは続ける。切れた接続では、やり直さない
      const isRefused = e instanceof TooSlow || (typeof e.errno === "number" && e.sqlState !== undefined);
      if (fromLinkedTable(e) || !isRefused) throw e;
      isPlain = true;
      return withoutTold(source, one);
    })
    .catch((e) => {
      if (e instanceof TooSlow) throw new ImportError(message("source.timeout"));
      throw fromLinkedTable(e) ? new ImportError(message("source.linkedTable")) : e;
    });
  const definition = parseDefinition(String(text));
  if (!definition) throw new ImportError(message("source.unreadable"));
  return isPlain ? { ...definition, isPlain } : definition;
}

type One = (sql: string) => Promise<unknown[]>;
class TooSlow extends Error {}
/**
 * 上限に達した結果は、使わない。MySQL は、止めた所によっては、エラーにせずに、途中から空になった結果を返す。
 * 0 は上限なし
 */
async function whole(one: One, sql: string, milliseconds: number): Promise<unknown[]> {
  const start = performance.now();
  const found = await one(sql);
  if (milliseconds > 0 && performance.now() - start >= milliseconds) throw new TooSlow();
  return found;
}

/** 問い合わせの時間の上限の名前と、1 秒の大きさ。MySQL はミリ秒、MariaDB は秒。どちらも、0 は上限なし */
const limitOf = ({ product }: Source): [name: string, unit: number] =>
  product.database === "mysql" ? ["max_execution_time", 1000] : ["max_statement_time", 1];
const ownLimit = async (one: One, name: string): Promise<number> =>
  Number((await one(`SELECT @@SESSION.${name}`))[0]);

/** 知らせるだけの定義を除いて読む。DB や利用者が決めた上限のまま読む */
export async function withoutTold(source: Source, one: One): Promise<unknown[]> {
  const [name, unit] = limitOf(source);
  return whole(one, source.plainQuery, ((await ownLimit(one, name)) / unit) * 1000);
}

/**
 * 知らせるだけの定義も含めて読む。時間がかかりすぎるときは、DB の側で止め、接続を保ったまま、除いて読み直せるようにする。
 * DB や利用者に、もっと短い上限が決めてあれば、延ばさない。終わったら、元の値に戻す
 */
export async function withTold(
  source: Source,
  connection: Connection,
  one: One,
  seconds: number,
): Promise<unknown[]> {
  const [name, unit] = limitOf(source);
  const own = await ownLimit(one, name);
  const used = own > 0 ? Math.min(own, seconds * unit) : seconds * unit;
  const limit = (value: number) => connection.query(`SET SESSION ${name} = ${value}`);
  await limit(used);
  try {
    return await whole(one, source.query, (used / unit) * 1000);
  } finally {
    await limit(own).catch(() => undefined);
  }
}

/**
 * 別の DB につなぐテーブルの、つなぐ先で起きたエラーか。定義を読む間のエラーだけを渡す。
 * ログインの失敗は、この DB へのものと同じ番号なので、接続するときのエラーとは区別できない。
 * エラーの文には、つなぐ先のホスト名やユーザー名が入る
 */
function fromLinkedTable(error: unknown): boolean {
  const { errno, message: text } = error as { errno?: unknown; message?: unknown };
  if (typeof errno !== "number") return false;
  // 2000 番台は、この DB が、つなぐ先に接続する側として受け取ったもの
  return (
    LINKED_TABLE_ERRORS.has(errno) ||
    (errno >= 2000 && errno < 3000) ||
    /^Received error\b/.test(String(text))
  );
}

/** つなぐ先の DB に断られた(1044、1045、1049、1130)、つなぐ先を読めない(1429〜1432) */
const LINKED_TABLE_ERRORS = new Set([1044, 1045, 1049, 1130, 1429, 1430, 1431, 1432]);

function explain(error: unknown, host: string, label: string): Message {
  // 名前から複数のアドレスが見つかったときは、まとめたエラーになる
  const e = (error instanceof AggregateError ? error.errors[0] : error) as Error & {
    code?: string;
    errno?: number;
  };
  // 問い合わせの時間の上限に達した。MariaDB と MySQL
  if (e.errno === 1969 || e.errno === 3024) return message("source.timeout");
  const known: Record<string, Message> = {
    ECONNREFUSED: message("source.refused", { product: label }),
    ER_ACCESS_DENIED_ERROR: message("source.wrongPassword"),
    ER_BAD_DB_ERROR: message("source.noDatabase"),
    ER_DBACCESS_DENIED_ERROR: message("source.noDatabaseAccess"),
    HANDSHAKE_NO_SSL_SUPPORT: message("source.noTls"),
    ER_SECURE_TRANSPORT_REQUIRED: message("source.tlsRequired"),
    ER_ACCESS_DENIED_NO_PASSWORD_ERROR: message("source.noPasswordLogin"),
    AUTH_SWITCH_PLUGIN_ERROR: explainPlugin(e.message),
    PROTOCOL_SEQUENCE_TIMEOUT: message("source.timeout"),
  };
  if (e.code === "ECONNREFUSED" && process.env.KASASAGI_IN_CONTAINER && isLocal(host)) {
    return LOCAL_FROM_CONTAINER;
  }
  const reason =
    e.code === "HANDSHAKE_SSL_ERROR"
      ? explainTls(e.message, AUTHORITY)
      : (explainConnection(e.code, AUTHORITY) ?? (e.code && known[e.code]));
  if (reason) return reason;
  return message("source.failed", { reason: e.message });
}

function explainPlugin(reason: string): Message {
  const name = reason.match(/unknown plugin (?:client_)?([a-z0-9_]+)/i)?.[1];
  if (name === undefined || name === "mysql_clear_password") {
    return message("source.unknownPlugin");
  }
  return message("source.unsupportedPlugin", { name });
}
