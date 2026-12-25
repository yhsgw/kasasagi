// 既存の MySQL と MariaDB の定義を読む。読み取り専用で、information_schema だけを見る(テーブルのデータは読まない)。
import { type Connection, type ConnectionOptions, createConnection } from "mysql2/promise";
import { type Definition, parseDefinition, type Source } from "../../core/dialects/mysql/catalog.ts";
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
export async function readDefinition(source: Source, input: ConnectionInput): Promise<Definition> {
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
    return await query(source, connection, database);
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
    throw new ImportError(`データベースを入力してください。あるのは: ${names.join("、") || "(なし)"}`);
  }
  const [text] = await one(source.query);
  const definition = parseDefinition(String(text));
  if (!definition) throw new ImportError("DB の定義を読めませんでした");
  return definition;
}

function explain(error: unknown, host: string, label: string): string {
  // 名前から複数のアドレスが見つかったときは、まとめたエラーになる
  const e = (error instanceof AggregateError ? error.errors[0] : error) as Error & { code?: string };
  const known: Record<string, string> = {
    ECONNREFUSED: `接続を断られました。ホスト名とポート番号、${label} が動いているかを確認してください`,
    ER_ACCESS_DENIED_ERROR: "ユーザー名かパスワードが違います",
    ER_BAD_DB_ERROR: "データベースがありません",
    ER_DBACCESS_DENIED_ERROR: "データベースがないか、読む権限がありません",
    HANDSHAKE_NO_SSL_SUPPORT: "サーバーが暗号化(TLS)に対応していません",
    ER_SECURE_TRANSPORT_REQUIRED: "サーバーが暗号化(TLS)を求めています。通信の暗号化の設定を変えてください",
    ER_ACCESS_DENIED_NO_PASSWORD_ERROR:
      "このユーザーは、パスワードでは接続できません(unix_socket など)。パスワードで接続するユーザーを使ってください",
    AUTH_SWITCH_PLUGIN_ERROR: explainPlugin(e.message),
    PROTOCOL_SEQUENCE_TIMEOUT: "時間内に終わりませんでした",
  };
  if (e.code === "ECONNREFUSED" && process.env.KASASAGI_IN_CONTAINER && isLocal(host)) {
    return LOCAL_FROM_CONTAINER;
  }
  const reason =
    e.code === "HANDSHAKE_SSL_ERROR"
      ? explainTls(e.message, AUTHORITY)
      : (explainConnection(e.code, AUTHORITY) ?? (e.code && known[e.code]));
  if (reason) return reason;
  return `取り込めませんでした: ${e.message}`;
}

function explainPlugin(message: string): string {
  const name = message.match(/unknown plugin (?:client_)?([a-z0-9_]+)/i)?.[1];
  if (name === undefined || name === "mysql_clear_password") {
    return "対応していない認証の方式です。IAM などのトークンを使うときは、証明書も確かめる設定にしてください";
  }
  return `認証の方式 ${name} には対応していません。mysql_native_password などの、対応している方式のユーザーで接続してください`;
}
