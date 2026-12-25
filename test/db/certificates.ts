// テスト用の認証局と証明書を作る。openssl が使える PostgreSQL のコンテナで作り、コンテナと一緒に消える。
import pg from "pg";

const NEW_KEY = "-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes";

export interface Certificates {
  ca: string;
  /** 関係のない認証局 */
  other: string;
  server: { cert: string; key: string };
  /** 同じ認証局が、別のホストに出した証明書 */
  anotherHost: { cert: string; key: string };
}

export async function makeCertificates(host: string): Promise<Certificates> {
  const db = new pg.Client({ host: process.env.TEST_DATABASES?.split(",")[0], user: "postgres" });
  await db.connect();
  const dir = `/tmp/certificates-${host}`;
  const authority = (name: string) =>
    `openssl req -x509 ${NEW_KEY} -days 2 -subj /CN=${name} -keyout ${name}.key -out ${name}.pem`;
  const server = (name: string, dns: string) => [
    `openssl req ${NEW_KEY} -subj /CN=${dns} -addext subjectAltName=DNS:${dns} -keyout ${name}.key -out ${name}.csr`,
    `openssl x509 -req -in ${name}.csr -CA ca.pem -CAkey ca.key -copy_extensions copy -days 2 -out ${name}.pem`,
  ];
  const script = [
    `mkdir -p ${dir} && cd ${dir}`,
    authority("ca"),
    authority("other"),
    ...server("server", host),
    ...server("another", "another.invalid"),
  ].join(" && ");
  try {
    await db.query(`copy (select 1) to program ${db.escapeLiteral(`cat >/dev/null; { ${script}; } 2>&1`)}`);
    const read = async (name: string): Promise<string> =>
      (await db.query("select pg_read_file($1) as text", [`${dir}/${name}`])).rows[0].text;
    return {
      ca: await read("ca.pem"),
      other: await read("other.pem"),
      server: { cert: await read("server.pem"), key: await read("server.key") },
      anotherHost: { cert: await read("another.pem"), key: await read("another.key") },
    };
  } finally {
    await db.end();
  }
}
