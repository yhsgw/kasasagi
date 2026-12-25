// テスト用の PostgreSQL に、テストごとの空のデータベースを用意する。
import pg from "pg";

const hosts = process.env.TEST_DATABASES?.split(",") ?? [];
if (hosts.length === 0) throw new Error("TEST_DATABASES がありません。./dev test-db から実行してください");
export const HOSTS: readonly string[] = hosts;

let serial = 0;

export async function withDatabase<T>(
  host: string,
  run: (client: pg.Client, name: string) => Promise<T>,
): Promise<T> {
  const name = `t_${process.pid}_${Date.now()}_${serial++}`;
  const admin = new pg.Client({ host, user: "postgres", database: "postgres" });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const client = new pg.Client({ host, user: "postgres", database: name });
    await client.connect();
    try {
      return await run(client, name);
    } finally {
      await client.end();
    }
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }
}

/**
 * テストのために作った認証局の証明書で、DB の TLS を有効にする。
 * 認証局と鍵は DB のコンテナの中で作り、コンテナと一緒に消える。
 */
export async function enableTls(db: pg.Client, host: string): Promise<{ ca: string; other: string }> {
  const authority = (name: string) =>
    `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=${name} -keyout ${name}.key -out ${name}.pem`;
  const script = [
    "cd /tmp && umask 077",
    authority("ca"),
    authority("other"),
    `openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj /CN=${host} -addext subjectAltName=DNS:${host} -keyout server.key -out server.csr`,
    "openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -copy_extensions copy -days 2 -out server.pem",
  ].join(" && ");
  await db.query(`copy (select 1) to program ${db.escapeLiteral(`cat >/dev/null; { ${script}; } 2>&1`)}`);
  for (const [name, value] of [
    ["ssl_cert_file", "/tmp/server.pem"],
    ["ssl_key_file", "/tmp/server.key"],
    ["ssl", "on"],
  ]) {
    await db.query(`alter system set ${name} = '${value}'`);
  }
  await db.query("select pg_reload_conf()");
  for (let i = 0; i < 100; i++) {
    const { rows } = await db.query("select current_setting('ssl') as ssl");
    if (rows[0].ssl === "on") break;
    await new Promise((done) => setTimeout(done, 50));
  }
  const read = async (name: string): Promise<string> =>
    (await db.query("select pg_read_file($1) as text", [`/tmp/${name}.pem`])).rows[0].text;
  return { ca: await read("ca"), other: await read("other") };
}
