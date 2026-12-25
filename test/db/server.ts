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
