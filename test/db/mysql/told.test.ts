// 取り込めないことを、知らせるだけにする定義。MySQL と MariaDB。
import { randomBytes } from "node:crypto";
import type { Connection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { compareWith, judge, NO_RENAMES, type Other } from "../../../src/core/compare/evaluate.ts";
import { formatReport } from "../../../src/core/compare/report.ts";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import {
  type Definition,
  modelFromDefinition,
  parseDefinition,
  type Source,
} from "../../../src/core/dialects/mysql/catalog.ts";
import { TOLD_ONLY } from "../../../src/core/dialects/notes.ts";
import { reportImport, writeImport } from "../../../src/core/import-report.ts";
import {
  itemsFrom,
  type NotImported,
  noticeLines,
  serializeNotImported,
  withNotice,
} from "../../../src/core/not-imported.ts";
import { fitTo, replaceBy } from "../../../src/core/not-imported-fit.ts";
import { translator } from "../../../src/i18n/message.ts";
import { readDefinition, withoutTold, withTold } from "../../../src/server/import/mysql.ts";
import { withDatabase } from "./server.ts";
import { MARIADB_TARGET, MYSQL_TARGET } from "./target.ts";

const BASE = `
  CREATE TABLE t (id int PRIMARY KEY, a varchar(20), b int, KEY t_a (a));
  CREATE TABLE p (id int AUTO_INCREMENT PRIMARY KEY, t_id int, FOREIGN KEY (t_id) REFERENCES t (id));
`;
const TARGETS = [MYSQL_TARGET, MARIADB_TARGET].flatMap(({ source, hosts }) =>
  hosts.map((host): [string, Source] => [host, source]),
);

describe.each(TARGETS)("%s", (host, source) => {
  const kind = source.product.database;
  const from = (definition: Definition) => modelFromDefinition(source, "x", definition);
  type Found = ReturnType<typeof from>;
  const look = async (database: string, login: { user: string; password?: string } = { user: "root" }) =>
    from(await readDefinition(source, { host, database, ...login }));
  const only = ({ skipped }: Found, codes: readonly string[]) =>
    skipped.filter((s) => codes.includes(s.code)).map((s) => [s.code, s.name, s.detail, s.table]);
  const told = (found: Found) => only(found, TOLD_ONLY);
  const notChecked = (found: Found) => only(found, ["notChecked"]).map(([, name, detail]) => [name, detail]);
  const otherOf = (found: Found): Other => ({ ...found, theirs: { kind: "database", database: kind } });
  const compared = (found: Found) => {
    const other = otherOf(found);
    return judge({
      ...{ mine: found.model, file: "x.kasasagi.json", other, renames: NO_RENAMES },
      found: compareWith(found.model, other, NO_RENAMES),
      ...{ recorded: new Set<string>(), matched: new Set<string>(), reviewedFile: "x", ignore: [] },
    });
  };
  const withUser = async (db: Connection, run: (user: string, password: string) => Promise<void>) => {
    const user = `told_${randomBytes(4).toString("hex")}`;
    const password = randomBytes(12).toString("hex");
    await db.query(`CREATE USER ${user} IDENTIFIED BY '${password}'`);
    try {
      await run(user, password);
    } finally {
      await db.query(`DROP USER ${user}`);
    }
  };

  test("特別な指定のない DB では、1 件も出ない", async () => {
    await withDatabase(host, async (db, database) => {
      const [[server]] = (await db.query("SELECT @@GLOBAL.collation_server AS name")) as never as [
        [{ name: string }],
      ];
      await db.query(`ALTER DATABASE ${database} COLLATE ${server.name}; ${BASE}`);
      const found = await look(database);
      expect(found.skipped).toEqual([]);
      expect(found.unsure).toBeUndefined();
    });
  });

  test("照合順序は、データベースの既定がサーバーと違えば 1 件、既定と違うテーブルは 1 つずつ", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(
        `ALTER DATABASE ${database} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_520_ci; ${BASE}
         CREATE TABLE odd (id int PRIMARY KEY, a varchar(9)) COLLATE utf8mb4_bin;
         CREATE VIEW v AS SELECT id FROM odd`,
      );
      const found = await look(database);
      expect(told(found)).toEqual([
        ["tableCollation", "odd", "COLLATE utf8mb4_bin", "odd"],
        ["databaseCollation", "utf8mb4_unicode_520_ci", "", undefined],
      ]);
      const report = compared(found);
      expect([report.result, report.notCompared.length]).toEqual(["same", 0]);
      const t = translator("ja");
      expect(reportImport(otherOf(found), "x", t)).toMatchObject({ result: "created", notImported: [] });
      for (const text of [formatReport(report, "text", "ja"), writeImport(otherOf(found), "x", t)]) {
        expect(text).toContain("テーブルの照合順序 odd: COLLATE utf8mb4_bin");
        expect(text).not.toContain("見つかりませんでした");
      }
    });
  });

  test.runIf(kind === "mysql")(
    "カラムに指定した SRID を、0 も含めて知らせる。指定がなければ知らせない",
    async () => {
      await withDatabase(host, async (db, database) => {
        await db.query(
          "CREATE TABLE g (id int PRIMARY KEY, at point NOT NULL SRID 4326, flat point SRID 0, free point)",
        );
        expect(only(await look(database), ["srid"])).toEqual([
          ["srid", "g.at", "SRID 4326", "g"],
          ["srid", "g.flat", "SRID 0", "g"],
        ]);
      });
    },
  );

  test("権限は、付いているテーブルとビューの数だけを知らせ、相手の名前はどこにも出さない", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(`${BASE} CREATE VIEW v AS SELECT id FROM t; CREATE TABLE gone (id int)`);
      await withUser(db, async (user, password) => {
        const [other, role] = [`zzuserzz_${process.pid}`, `zzrolezz_${process.pid}`];
        await db.query(`CREATE USER ${other}@'192.0.2.9'`);
        try {
          await db.query(`
            GRANT SELECT, INSERT ON ${database}.t TO ${other}@'192.0.2.9'; GRANT SELECT ON ${database}.t TO ${user};
            GRANT SELECT (id) ON ${database}.v TO ${other}@'192.0.2.9'; GRANT SELECT ON ${database}.gone TO ${user};
            GRANT SELECT ON ${database}.* TO ${user}; DROP TABLE gone`);
          const found = await look(database);
          const count = only(found, ["privileges"]);
          expect(count).toEqual([["privileges", "TABLES", { code: "grantedTables", tables: 2 }, undefined]]);
          const notImported = itemsFrom(found.model, found.skipped);
          const record: NotImported = { formatVersion: 1, database: kind, notImported };
          const everywhere = [
            JSON.stringify(found),
            serializeNotImported(record),
            withNotice(generateDdl(found.model), noticeLines(record, found.model)),
            formatReport(compared(found), "json", "en"),
            writeImport(otherOf(found), "x", translator("ja")),
          ].join("\n");
          for (const hidden of [other, user, "192.0.2.9"]) expect(everywhere).not.toContain(hidden);

          // ほかの利用者の分が見えない利用者には出ない。自分と、自分のロールの分は数えない。記録からも消さない
          const activate = `SET DEFAULT ROLE ${role} ${kind === "mysql" ? "TO" : "FOR"} ${user}`;
          await db.query(
            `CREATE ROLE ${role}; GRANT SELECT ON ${database}.p TO ${role}; GRANT ${role} TO ${user}; ${activate}`,
          );
          const less = await look(database, { user, password });
          expect(only(less, ["privileges"])).toEqual([]);
          expect(less.unsure).toContain("privileges");
          const before = notImported.find((i) => i.code === "privileges");
          expect(before).toBeDefined();
          const after = replaceBy(record, found.model, less).items;
          expect(after.find((i) => i.code === "privileges")).toEqual(before);
          const fit = fitTo(record, found.model, otherOf(less), new Map());
          // 権限が見えないことは、いつもなので足さない
          const added = fit.set.items.filter((i) => i.code === "notChecked").map((i) => i.name);
          expect(added.sort()).toEqual(["event", "routine", "trigger"]);
          expect(fit.gone).toBe(0);
        } finally {
          await db.query(`DROP USER ${other}@'192.0.2.9'; DROP ROLE IF EXISTS ${role}`);
        }
      });
    });
  });

  test("閲覧用の利用者には、確かめられない種類を知らせる。結果は変わらない", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(BASE);
      await withUser(db, async (user, password) => {
        await db.query(`GRANT SELECT ON ${database}.* TO ${user}`);
        const found = await look(database, { user, password });
        const noPrivilege = { code: "noPrivilege" };
        expect(notChecked(found)).toEqual([
          ["event", noPrivilege],
          ["routine", noPrivilege],
          ["trigger", noPrivilege],
        ]);
        expect(compared(found).notCompared.filter((n) => n.code === "notChecked")).toEqual([]);
        const text = formatReport(compared(found), "text", "ja");
        expect(text).toContain("調べていないもの トリガー");
        expect(text).not.toContain("見つかりませんでした");
        expect(text).not.toContain("ここにも出ません");
        if (kind === "mariadb") {
          // 期間のあるテーブルがあるときだけ、その期間を使うキーかどうかが分からない
          await db.query(
            "CREATE TABLE w (id int, s date, e date, PERIOD FOR p (s, e), UNIQUE KEY u (id, p WITHOUT OVERLAPS))",
          );
          const unseen = await look(database, { user, password });
          expect(notChecked(unseen)[3]).toEqual(["w.WITHOUT OVERLAPS", noPrivilege]);
          expect(JSON.stringify(only(await look(database), ["notChecked"]))).toBe("[]");
          // テーブルやカラムに付いた権限で、キーが見えているテーブルでは、調べてある
          const keys = "UNIQUE KEY u (id, p WITHOUT OVERLAPS), UNIQUE KEY v (n, p WITHOUT OVERLAPS)";
          for (const name of ["seen", "part"])
            await db.query(
              `CREATE TABLE ${name} (id int, n int, s date, e date, PERIOD FOR p (s, e), ${keys})`,
            );
          await db.query(`GRANT INSERT ON ${database}.seen TO ${user}`);
          await db.query(`GRANT INSERT (id) ON ${database}.part TO ${user}`);
          const some = await look(database, { user, password });
          expect(notChecked(some).map(([name]) => name)).toEqual([
            ...["event", "routine", "trigger"],
            "w.WITHOUT OVERLAPS",
          ]);
          expect(only(some, ["constraint"]).map(([, name]) => name)).toEqual([
            "part.u",
            "part.v",
            "seen.u",
            "seen.v",
          ]);
        }
        // 全体が見えていると言い切れない利用者には、前からある説明だけを出す
        await db.query(`REVOKE ALL, GRANT OPTION FROM ${user}; GRANT SELECT ON ${database}.t TO ${user}`);
        const part = await look(database, { user, password });
        expect([part.partial, notChecked(part)]).toEqual([true, []]);
        await db.query(`GRANT ALL ON ${database}.* TO ${user}`);
        expect(notChecked(await look(database, { user, password }))).toEqual([]);
      });
    });
  });

  test("知らせるだけの定義の問い合わせを断られても、前の版の問い合わせで書き出したファイルでも、取り込める", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(`${BASE} CREATE TABLE odd (id int PRIMARY KEY) COLLATE utf8mb4_bin`);
      const all = await look(database);
      const broken = { ...source, query: source.query.replace("DEFAULT_COLLATION_NAME", "NO_SUCH_COLUMN") };
      expect(broken.query).not.toBe(source.query);
      const refused = from(await readDefinition(broken, { host, database, user: "root" }));
      const [rows] = await db.query({
        ...{ sql: source.plainQuery, rowsAsArray: true },
        typeCast: (field) => field.string("utf8"),
      });
      const file = from(parseDefinition(String((rows as string[][])[0]?.[0])) as Definition);
      for (const [found, code] of [
        [refused, "queryFailed"],
        [file, "oldExport"],
      ] as const) {
        expect(found.model).toEqual(all.model);
        expect(told(found)).toEqual([]);
        expect(notChecked(found).map(([name]) => name)).toEqual([...source.told].sort());
        expect(new Set(notChecked(found).map(([, detail]) => JSON.stringify(detail)))).toEqual(
          new Set([JSON.stringify({ code })]),
        );
        expect(found.unsure).toEqual(source.told);
        expect(compared(found).result).toBe(compared(all).result);
      }
    });
  });

  test("時間がかかりすぎるときは、知らせるだけの定義を除いて読み直す", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(BASE);
      const slow = source.query.replace(
        "@@GLOBAL.collation_server",
        "IF(BENCHMARK(1000000000, SHA2('a', 512)), 'x', 'y')",
      );
      expect(slow).not.toBe(source.query);
      const input = { host, database, user: "root" };
      const found = from(await readDefinition({ ...source, query: slow }, input, 1));
      expect(found.model).toEqual((await look(database)).model);
      expect(notChecked(found)[0]?.[1]).toEqual({ code: "queryFailed" });
    });
  });

  test("時間の上限は、先に決めてあるものより延ばさず、終わったら元の値に戻す", async () => {
    await withDatabase(host, async (db) => {
      const [name, unit] = kind === "mysql" ? ["max_execution_time", 1000] : ["max_statement_time", 1];
      const one = async (sql: string) => {
        const [rows] = await db.query({ sql, rowsAsArray: true });
        return (rows as unknown[][]).map((row) => row[0]);
      };
      const query = `SELECT @@SESSION.${name}`;
      const limit = async () => Number((await one(query))[0]) / unit;
      for (const [own, used] of [
        [0, 30],
        [5, 5],
        [100, 30],
      ] as const) {
        await db.query(`SET SESSION ${name} = ${own * unit}`);
        const [seen] = await withTold({ ...source, query }, db, one, 30);
        expect([Number(seen) / unit, await limit()]).toEqual([used, own]);
        await expect(withTold({ ...source, query: "SELECT nothing" }, db, one, 30)).rejects.toThrow();
        expect(await limit()).toBe(own);
      }
      // 先に決めてある短い上限で止まる。途中までの結果は使わない
      await db.query(`SET SESSION ${name} = ${unit}`);
      const slow = "SELECT BENCHMARK(1000000000, SHA2('a', 512))";
      await expect(withTold({ ...source, query: slow }, db, one, 30)).rejects.toThrow();
      expect(await limit()).toBe(1);
      // 除いて読み直すときも同じ。MySQL の SLEEP は、上限で止まると、エラーにせずに値を返す
      const short = { ...source, plainQuery: "SELECT SLEEP(3)" };
      await expect(withoutTold(short, one)).rejects.toThrow();
      await db.query(`SET SESSION ${name} = 0`);
      expect(await withoutTold({ ...source, plainQuery: "SELECT 7" }, one)).toEqual([7]);
    });
  });

  test("除いて読み直しても、先に決めてある上限に達したら、時間内に終わらなかったと断る", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(BASE);
      await withUser(db, async (user, password) => {
        await db.query(`GRANT ALL ON ${database}.* TO ${user}`);
        const [name, short] = kind === "mysql" ? ["max_execution_time", 500] : ["max_statement_time", 0.5];
        // ほかのテストの利用者には、上限を付けない
        await db.query("SET GLOBAL init_connect = ?", [
          `SET SESSION ${name} = IF(CURRENT_USER() LIKE '${user}@%', ${short}, 0)`,
        ]);
        try {
          const read = (plainQuery: string) =>
            readDefinition(
              { ...source, query: "SELECT nothing", plainQuery },
              { host, database, user, password },
            );
          await expect(read(source.plainQuery)).resolves.toBeDefined();
          // MySQL は、SLEEP の途中で止めると値を返し、行を読む途中で止めるとエラーを返す
          const many = ["a", "b", "c", "d"].map((t) => `information_schema.COLLATIONS ${t}`).join(", ");
          for (const slow of [
            "SELECT SLEEP(3)",
            `SELECT COUNT(*) FROM ${many} WHERE a.ID + b.ID + c.ID + d.ID < 0`,
          ])
            await expect(read(slow), slow).rejects.toMatchObject({ text: { key: "source.timeout" } });
        } finally {
          await db.query("SET GLOBAL init_connect = ''");
        }
      });
    });
  });

  test("前の SQL で書き出したファイルの「調べていない」は、調べられる利用者で取り込み直すまで残る", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(BASE);
      await withUser(db, async (user, password) => {
        await db.query(`GRANT SELECT ON ${database}.* TO ${user}`);
        const all = await readDefinition(source, { host, database, user: "root" });
        const { databaseCollation: _, ...old } = all;
        const first = from(old);
        const record: NotImported = {
          ...{ formatVersion: 1, database: kind },
          notImported: itemsFrom(first.model, first.skipped),
        };
        const left = (found: Found) => {
          const { items } = replaceBy(record, first.model, found);
          const fit = fitTo(record, first.model, otherOf(found), new Map());
          const names = items.filter((i) => i.code === "notChecked").map((i) => i.name);
          return [names.filter((n) => source.told.includes(n as never)), fit.gone];
        };
        expect(left(first)).toEqual([expect.arrayContaining([...source.told]), 0]);
        expect(left(await look(database, { user, password }))).toEqual([
          ["privileges"],
          source.told.length - 1,
        ]);
        expect(left(from(all))).toEqual([[], source.told.length]);
      });
    });
  });

  test("多くのテーブルに、多くの利用者の権限が付いていても、遅くならない", { timeout: 60_000 }, async () => {
    await withDatabase(host, async (db, database) => {
      const all = Array.from({ length: 400 }, (_, i) => `t${i}`);
      const users = Array.from({ length: 10 }, (_, i) => `many_${process.pid}_${i}`);
      await db.query(all.map((t) => `CREATE TABLE ${t} (id int PRIMARY KEY)`).join(";"));
      await db.query(users.map((u) => `CREATE USER ${u}`).join(";"));
      try {
        await db.query(
          all.map((t) => `GRANT SELECT, INSERT, UPDATE, DELETE ON ${database}.${t} TO ${users}`).join(";"),
        );
        const found = from(await readDefinition(source, { host, database, user: "root" }, 3));
        expect(notChecked(found)).toEqual([]);
        expect(only(found, ["privileges"])[0]?.[2]).toEqual({ code: "grantedTables", tables: 400 });
      } finally {
        await db.query(`DROP USER ${users}`);
      }
    });
  });
});
