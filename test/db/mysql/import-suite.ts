// モデル → DDL → MySQL か MariaDB → 取り込みで、元の定義に戻ることを確かめる。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { modelFromDefinition, parseDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { canonicalType } from "../../../src/core/dialects/mysql/types.ts";
import { parseModel, serializeModel } from "../../../src/core/file.ts";
import { type Model, resolveType } from "../../../src/core/model.ts";
import type { ConnectionInput } from "../../../src/server/import/connection.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { generateModel } from "../../generate.ts";
import { builtinNamesModel, cyclicModel } from "../../samples.ts";
import { withDatabase } from "./server.ts";
import type { Target } from "./target.ts";

/** DDL に残らない情報(型ドメイン、多重度の細かい区別、配置、主キーの名前)を除いた形 */
function comparableForm(model: Model): string {
  return serializeModel({
    ...model,
    domains: [],
    layout: {},
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({
        ...c,
        domain: undefined,
        type: canonicalType(resolveType(model, c)),
        notNull: c.notNull || t.primaryKey?.columns.includes(c.name) || undefined,
      })),
      primaryKey: t.primaryKey && { columns: t.primaryKey.columns },
    })),
    relations: model.relations.map((r) => ({ ...r, childCardinality: "0..n" })),
  });
}

const withoutActions = (model: Model): Model => ({
  ...model,
  relations: model.relations.map(({ onDelete: _, onUpdate: __, ...r }) => r),
});

export function testImport({ source, hosts, convert, tricky, unsupported }: Target): void {
  const example = (name: string) =>
    convert(
      parseModel(readFileSync(new URL(`../../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
    );

  const read = (input: ConnectionInput) => readDefinition(source, input);
  const importFrom = async (host: string, database: string, name = "x") =>
    modelFromDefinition(source, name, await read({ host, database, user: "root" }));

  describe.each(hosts)("%s", (host) => {
    test.each<[string, Model]>([
      ["例 shop", example("shop")],
      ["例 library", example("library")],
      ["難しい組み合わせ", tricky()],
      ["循環する参照", convert(cyclicModel())],
      ["組み込みと同じ名前", convert(builtinNamesModel())],
      ["100 テーブル", convert(generateModel(100))],
    ])("往復すると元の定義に一致する: %s", async (_title, model) => {
      await withDatabase(host, async (db, database) => {
        await db.query(generateDdl(model));
        const { model: back, skipped } = await importFrom(host, database, model.name);
        expect(comparableForm(back)).toBe(comparableForm(model));
        expect(skipped).toEqual([]);
      });
    });

    test("利用者が流した問い合わせの結果のファイルからも、同じ内容を読める", async () => {
      await withDatabase(host, async (db, database) => {
        await db.query(generateDdl(tricky()));
        const [rows] = await db.query({
          sql: source.query,
          rowsAsArray: true,
          typeCast: (field) => field.string("utf8"),
        });
        const definition = parseDefinition(`${(rows as string[][])[0]?.[0]}\n`);
        expect(definition).toBeDefined();
        if (!definition) return;
        expect(modelFromDefinition(source, "x", definition)).toEqual(await importFrom(host, database));
      });
    });

    test("取り込めないものを、黙って落とさずに知らせる", async () => {
      await withDatabase(host, async (db, database) => {
        await db.query(unsupported.replaceAll("OTHER_DB", `${database}_other`));
        try {
          const { model, skipped } = await importFrom(host, database);
          const lines = skipped.map((s) => JSON.stringify(s).replaceAll(database, "DB")).sort();
          const text = `${serializeModel(model)}${lines.join("\n")}\n`;
          await expect(text).toMatchFileSnapshot(
            `../../frozen/${source.product.database}/import-unsupported.txt`,
          );
        } finally {
          await db.query(`DROP TABLE items; DROP DATABASE ${database}_other`);
        }
      });
    });

    test.each(["SELECT", "REFERENCES"])(
      "%s の権限だけの利用者でも、外部キーまで読める",
      async (privilege) => {
        await withDatabase(host, async (db, database) => {
          const user = `reader_${process.pid}`;
          const password = randomBytes(12).toString("hex");
          await db.query(generateDdl(tricky()));
          await db.query(
            `DROP USER IF EXISTS ${user}; CREATE USER ${user} IDENTIFIED BY '${password}'; GRANT ${privilege} ON ${database}.* TO ${user}`,
          );
          const env = { ...process.env };
          try {
            const { model, skipped } = modelFromDefinition(
              source,
              "x",
              await read({ host, database, user, password }),
            );
            // MariaDB では、SELECT だけだと外部キーの動作が見えない
            const readsActions = source.product.database === "mysql" || privilege === "REFERENCES";
            if (privilege === "REFERENCES") {
              // 定義は見えても、データは読めない
              const reader = await createConnection({ host, database, user, password });
              await expect(reader.query("SELECT * FROM `order`")).rejects.toThrow(/denied/);
              await reader.end();
            }
            const all = (await importFrom(host, database)).model;
            expect(model).toEqual(readsActions ? all : withoutActions(all));
            // 読めなかった動作は、一覧で知らせる
            const unread = skipped.filter((s) => s.kind === "外部キーの動作");
            expect(unread).toHaveLength(readsActions ? 0 : all.relations.length);
            await expect(read({ host, database, user, password: "wrong" })).rejects.toThrow(
              "ユーザー名かパスワードが違います",
            );
            await expect(read({ host, database: "mysql", user, password })).rejects.toThrow(
              "データベースがないか、読む権限がありません",
            );
            await expect(read({ host, user, password })).rejects.toThrow(
              new RegExp(`データベースを入力してください。あるのは: ${database}$`),
            );
            Object.assign(process.env, {
              MYSQL_HOST: host,
              MYSQL_DATABASE: database,
              MYSQL_USER: user,
              MYSQL_PWD: password,
            });
            await read({});
          } finally {
            process.env = env;
            await db.query(`DROP USER ${user}`);
          }
        });
      },
    );

    test("取り込みと同じ設定の接続では、管理者でも DDL と書き込みを断られる", async () => {
      await withDatabase(host, async (db) => {
        await db.query("CREATE TABLE t (id int); SET SESSION TRANSACTION READ ONLY");
        await expect(db.query("CREATE TABLE u (id int)")).rejects.toThrow(/READ ONLY/);
        await expect(db.query("INSERT INTO t VALUES (1)")).rejects.toThrow(/READ ONLY/);
        await db.query("SET SESSION TRANSACTION READ WRITE");
      });
    });

    test("つながらないときの説明", async () => {
      const at = (more: object) => read({ host, user: "root", database: "mysql", ...more });
      await expect(at({ port: "5999" })).rejects.toThrow("接続を断られました");
      await expect(at({ host: "no-such-host.invalid" })).rejects.toThrow("ホストが見つかりません");
      await expect(at({ database: "no_such_db" })).rejects.toThrow("データベースがありません");
      await expect(at({ port: "abc" })).rejects.toThrow("ポート番号が正しくありません");
    });
  });
}
