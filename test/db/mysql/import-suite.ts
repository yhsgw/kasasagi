// モデル → DDL → MySQL か MariaDB → 取り込みで、元の定義に戻ることを確かめる。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { compareModels } from "../../../src/core/compare/diff.ts";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { modelFromDefinition, parseDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { canonicalType } from "../../../src/core/dialects/mysql/types.ts";
import { parseModel, serializeModel } from "../../../src/core/file.ts";
import { type Model, resolveType } from "../../../src/core/model.ts";
import { itemsFrom, type NotImported, placeOf } from "../../../src/core/not-imported.ts";
import { fitTo, replaceBy } from "../../../src/core/not-imported-fit.ts";
import type { ConnectionInput } from "../../../src/server/import/connection.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { differencesFrom, expectSampleComparison, sampleTables } from "../../compare-samples.ts";
import { generateModel } from "../../generate.ts";
import { written } from "../../notes.ts";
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
        expect(differencesFrom(model, back)).toEqual([]);
      });
    });

    test("人が書いたままの型とデフォルトを、DB の書き直したものと比べられる", async () => {
      await withDatabase(host, async (db, database) => {
        const { model, sql } = sampleTables(source.product.database);
        await db.query(sql);
        const { model: back, skipped } = await importFrom(host, database);
        expectSampleComparison(model, back, skipped);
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
          const lines = written(skipped)
            .map((s) => JSON.stringify(s).replaceAll(database, "DB"))
            .sort();
          // 改名していないのに、改名したようには出さない
          const placed = itemsFrom(model, skipped).map((i) => placeOf(i, source.product.database));
          expect(placed.filter((p) => p.imported !== undefined)).toEqual([]);
          const text = `${serializeModel(model)}${lines.join("\n")}\n`;
          await expect(text).toMatchFileSnapshot(
            `../../frozen/${source.product.database}/import-unsupported.txt`,
          );
        } finally {
          await db.query(`DROP TABLE items; DROP DATABASE ${database}_other`);
        }
      });
    });

    test("全部のテーブルが見えていると言い切れない利用者を見分け、「モデルだけにある」と断定しない", async () => {
      await withDatabase(host, async (db, database) => {
        const [user, role] = [`partial_${process.pid}`, `partial_role_${process.pid}`];
        const password = randomBytes(12).toString("hex");
        await db.query(
          "CREATE TABLE seen (id int, name int, KEY k (id, name)); CREATE TABLE unseen (id int)",
        );
        const all = (await importFrom(host, database)).model;
        const isMysql = source.product.database === "mysql";
        const like = database.replaceAll("_", "\\_").replace(/.$/, "%");
        const withRole = `CREATE ROLE ${role}; GRANT SELECT ON ${database}.* TO ${role}; GRANT ${role} TO ${user}`;
        const activate = `SET DEFAULT ROLE ${role} ${isMysql ? "TO" : "FOR"} ${user}`;
        const cases: [grants: string, partial: boolean, tables: number][] = [
          [`GRANT SELECT ON ${database}.* TO ${user}`, false, 2],
          [`GRANT REFERENCES ON *.* TO ${user}`, false, 2],
          [`GRANT SELECT ON \`${like}\`.* TO ${user}`, false, 2],
          [`GRANT SELECT ON ${database}.seen TO ${user}`, true, 1],
          [`GRANT SELECT (id) ON ${database}.seen TO ${user}`, true, 1],
          [`GRANT EXECUTE ON ${database}.* TO ${user}; GRANT SELECT ON ${database}.seen TO ${user}`, true, 1],
          // 見えてはいるが、確かめられない
          [`${withRole}; ${activate}`, true, 2],
          // 有効でないロールの権限は使えない
          [`${withRole}; GRANT EXECUTE ON ${database}.* TO ${user}`, true, 0],
        ];
        const clean = () => db.query(`DROP USER IF EXISTS ${user}; DROP ROLE IF EXISTS ${role}`);
        try {
          for (const [grants, partial, tables] of cases) {
            await clean();
            await db.query(`CREATE USER ${user} IDENTIFIED BY '${password}'; ${grants}`);
            const found = modelFromDefinition(source, "x", await read({ host, database, user, password }));
            expect({ grants, partial: found.partial ?? false, tables: found.model.tables.length }).toEqual({
              grants,
              partial,
              tables,
            });
            const { differences } = compareModels(all, found.model, {
              from: "database",
              skipped: found.skipped,
              partial,
            });
            expect(differences.filter((d) => d.certainty === "sure")).toEqual([]);
          }
        } finally {
          await clean();
        }
      });
    });

    test("権限が足りずに見えない種類を、記録に「なくなった」と伝えない", async () => {
      await withDatabase(host, async (db, database) => {
        const user = `unsure_${process.pid}`;
        const password = randomBytes(12).toString("hex");
        const as = (grants: string) =>
          db.query(
            `DROP USER IF EXISTS ${user}; CREATE USER ${user} IDENTIFIED BY '${password}'; GRANT SELECT ON ${database}.* TO ${user}; ${grants}`,
          );
        const look = async () =>
          modelFromDefinition(source, "x", await read({ host, database, user, password }));
        try {
          await db.query(unsupported.replaceAll("OTHER_DB", `${database}_other`));
          // SELECT 文の中に、データベースの名前が残るビュー
          await db.query(`CREATE VIEW aliased AS SELECT \`${database}\`.id FROM items AS \`${database}\``);
          const all = await importFrom(host, database);
          expect(all.partial ?? all.unsure).toBeUndefined();
          const { database: kind } = all.model;
          const items = itemsFrom(all.model, all.skipped);
          expect(new Set(items.map((i) => i.code))).toContain("viewDatabaseName");
          const record: NotImported = { formatVersion: 1, database: kind, notImported: items };

          const isMysql = kind === "mysql";
          const names = [
            ...[
              "ALTER",
              "ALTER ROUTINE",
              "CREATE",
              "CREATE ROUTINE",
              "CREATE TEMPORARY TABLES",
              "CREATE VIEW",
            ],
            ...["DELETE", "DROP", "EVENT", "EXECUTE", "INDEX", "INSERT", "LOCK TABLES", "REFERENCES"],
            ...[
              "SHOW VIEW",
              "TRIGGER",
              "UPDATE",
              ...(isMysql ? [] : ["DELETE HISTORY", "SHOW CREATE ROUTINE"]),
            ],
          ];
          const everywhere = [...names, "SELECT", "PROCESS", ...(isMysql ? ["SHOW_ROUTINE"] : [])];
          const grants = [
            "",
            ...names.map((p) => `GRANT ${p} ON ${database}.* TO ${user}`),
            ...everywhere.map((p) => `GRANT ${p} ON *.* TO ${user}`),
            `GRANT TRIGGER ON ${database}.items TO ${user}`,
          ];
          for (const grant of grants) {
            await as(grant);
            const found = await look();
            expect(found.partial).toBeUndefined();
            const other = { ...found, theirs: { kind: "database" as const, database: kind } };
            const { gone } = fitTo(record, all.model, other, new Map());
            const { items: left } = replaceBy(record, all.model, found);
            const lost = items.filter((i) => !left.some((l) => l.id === i.id)).map((i) => i.id);
            expect({ grant, gone, lost }).toEqual({ grant, gone: 0, lost: [] });
          }
          // 見えると言い切れれば、なくなったものは除く
          await as(`GRANT ALL ON ${database}.* TO ${user}`);
          // ほかの利用者に付いた権限だけは、すべてのデータベースを読める利用者にしか見えない
          expect((await look()).unsure).toEqual(["privileges"]);
          await as(`GRANT TRIGGER ON ${database}.* TO ${user}`);
          await db.query("DROP TRIGGER items_trigger");
          const found = await look();
          const other = { ...found, theirs: { kind: "database" as const, database: kind } };
          expect(fitTo(record, all.model, other, new Map()).set.known).toEqual([
            "note:trigger:items.items_trigger",
          ]);
        } finally {
          await db.query(
            `DROP USER IF EXISTS ${user}; DROP TABLE IF EXISTS items; DROP DATABASE IF EXISTS ${database}_other`,
          );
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
            const { model, skipped, partial } = modelFromDefinition(
              source,
              "x",
              await read({ host, database, user, password }),
            );
            expect(partial).toBeUndefined();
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
            const unread = written(skipped).filter((s) => s.kind === "外部キーの動作");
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
