// テスト用の MySQL に、テストごとの空のデータベースを用意する。
import { type Connection, createConnection } from "mysql2/promise";

const hosts = process.env.TEST_MYSQL?.split(",") ?? [];
if (hosts.length === 0) throw new Error("TEST_MYSQL がありません。./dev test-db から実行してください");
export const HOSTS: readonly string[] = hosts;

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
