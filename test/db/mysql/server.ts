// テスト用の MySQL と MariaDB に、テストごとの空のデータベースを用意する。
import { type Connection, createConnection } from "mysql2/promise";

function hostsOf(variable: string): readonly string[] {
  const hosts = process.env[variable]?.split(",") ?? [];
  if (hosts.length === 0) throw new Error(`${variable} がありません。./dev test-db から実行してください`);
  return hosts;
}
export const HOSTS = hostsOf("TEST_MYSQL");
export const MARIADB_HOSTS = hostsOf("TEST_MARIADB");

let serial = 0;

export async function withDatabase<T>(
  host: string,
  run: (db: Connection, name: string) => Promise<T>,
): Promise<T> {
  const name = `t_${process.pid}_${Date.now()}_${serial++}`;
  const db = await createConnection({ host, user: "root", multipleStatements: true, charset: "utf8mb4" });
  try {
    await db.query(`CREATE DATABASE ${name}; USE ${name}`);
    return await run(db, name);
  } finally {
    await db.query(`DROP DATABASE IF EXISTS ${name}`);
    await db.end();
  }
}
