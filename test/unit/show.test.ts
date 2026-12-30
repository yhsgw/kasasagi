// モデルの一部だけを読む show の、結果の値と文字。コマンドとしての動きは test/server/show.test.ts で確かめる。
import { describe, expect, test } from "vitest";
import { hasCommands } from "../../src/core/compare/safe-text.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type Database, emptyModel, itemsOf, type Model, type Table } from "../../src/core/model.ts";
import { excerptOf, findNames, listModel, writeExcerpt, writeListing } from "../../src/core/show.ts";
import { translator } from "../../src/i18n/message.ts";
import { trickyBigQuery } from "../bigquery-samples.ts";
import { generateModel, withViews } from "../generate.ts";
import { trickyMariadb } from "../mariadb-samples.ts";
import { trickyMysql } from "../mysql-samples.ts";
import { cyclicModel, trickyModel } from "../samples.ts";
import { trickySqlite } from "../sqlite-samples.ts";
import { bigqueryViews, postgresqlViews, sqliteViews } from "../view-samples.ts";

const ja = translator("ja");
const show = (model: Model, names: string[], around = 0, formatted = true) =>
  writeExcerpt(excerptOf(model, formatted, names, around), "m.kasasagi.json", "kasasagi format", ja);
/** 知らせでない行 */
const contents = (output: string) =>
  output
    .trimEnd()
    .split("\n")
    .filter((line) => !line.startsWith("#"));
const notes = (output: string) =>
  output
    .trimEnd()
    .split("\n")
    .filter((line) => line.startsWith("#"))
    .join("\n");

const table = (name: string, more: Partial<Table> = {}): Table => ({
  name,
  columns: [{ name: "id", type: "bigint", notNull: true }],
  primaryKey: { columns: ["id"] },
  ...more,
});
const link = (
  child: string,
  parent: string,
  name = `${child}_${parent}_fkey`,
): Model["relations"][number] => ({
  name,
  child: { table: child, columns: ["id"] },
  parent: { table: parent, columns: ["id"] },
  childCardinality: "0..n",
});
const view = (name: string, ...sql: string[]): Model["views"][number] => ({ name, sql, columns: [] });
/** a ← b ← c ← d と、c を読む v、v を読む w。離れたところに z */
const chain = (): Model => ({
  ...emptyModel("x"),
  tables: ["a", "b", "c", "d", "z"].map((n) => table(n)),
  relations: [link("b", "a"), link("c", "b"), link("d", "c")],
  views: [view("v", "SELECT id FROM c"), view("w", "SELECT id FROM v")],
});
const namesIn = (model: Model, names: string[], around: number) => {
  const { value } = excerptOf(model, true, names, around);
  return [...value.tables, ...value.views].map((t) => (t as { name: string }).name).join("");
};

describe("見えた行を、そのまま探して書き換えられる", () => {
  const big = withViews(generateModel(1000), 100);
  const text = serializeModel(big);
  const lines = text.split("\n");
  /** 名前の行から求めた、テーブルとビューの始まる行 */
  const starts = new Map(
    lines.flatMap((line, i): [string, number][] => (/^ {6}"name": /.test(line) ? [[line, i - 1]] : [])),
  );
  const PARTS = 5;
  const shares = Array.from({ length: PARTS }, (_, i) => i);
  test.each(shares)(
    "1,000 テーブルと 100 ビューの 1 つずつで、すべての行が、続いた行ごと同じ(%i)",
    (share) => {
      let seen = 0;
      for (const { name } of itemsOf(big).filter((_, i) => i % PARTS === share)) {
        const excerpt = excerptOf(big, true, [name], 0);
        const own = excerpt.lines;
        const shown = contents(writeExcerpt(excerpt, "m.kasasagi.json", "kasasagi format", ja));
        expect(shown).toEqual([...own.domains, ...own.tables, ...own.views, ...own.relations]);
        const block = own.tables.length > 0 ? own.tables : own.views;
        const start = starts.get(`      "name": ${JSON.stringify(name)},`) as number;
        expect(lines.slice(start, start + block.length)).toEqual(block);
        for (const line of own.domains) expect(lines).toContain(line);
        seen += shown.length;
      }
      expect(seen).toBeGreaterThan(15_000 / PARTS);
    },
  );
  test("すべて選ぶと、どの節も、ファイルの続いた行と同じ。リレーションも、終わりの , も", () => {
    const { lines } = excerptOf(
      big,
      true,
      itemsOf(big).map((t) => t.name),
      0,
    );
    for (const part of ["domains", "tables", "views", "relations"] as const) {
      expect(lines[part].length).toBeGreaterThan(0);
      const at = text.indexOf(`  "${part}": [\n${lines[part].join("\n")}\n  ]`);
      expect(at, part).toBeGreaterThan(0);
    }
  });
  test("つながるものまで出しても、どの行もファイルにある", () => {
    const known = new Set(text.split("\n"));
    for (const t of big.tables.filter((_, i) => i % 10 === 0)) {
      const shown = contents(show(big, [t.name], 1));
      expect(shown.filter((line) => !known.has(line))).toEqual([]);
    }
  });

  const SAMPLES: [string, Model][] = [
    ["postgresql", trickyModel()],
    ["mysql", trickyMysql()],
    ["mariadb", trickyMariadb()],
    ["sqlite", trickySqlite()],
    ["bigquery", trickyBigQuery()],
    ["ビュー postgresql", postgresqlViews()],
    ["ビュー sqlite", sqliteViews()],
    ["ビュー bigquery", bigqueryViews()],
    ["輪", cyclicModel()],
  ];
  test.each(SAMPLES)("%s: 名前や式に変わった文字があっても、読み直せば同じ値になる", (_, sample) => {
    const model = parseModel(serializeModel(sample));
    const all = itemsOf(model).map((t) => t.name);
    const output = show(model, all);
    expect(hasCommands(output)).toBe(false);
    const body = contents(output).join("\n");
    const { value } = excerptOf(model, true, all, 0);
    const expected = [...value.domains, ...value.tables, ...value.views, ...value.relations];
    // 節の終わりには , がないので、補ってから読む
    expect(JSON.parse(`[${body.replace(/^( {4}(?:\S.*)?[}\]])$/gm, "$1,").replace(/,$/, "")}]`)).toEqual(
      expected,
    );
  });
});

describe("知らせと中身の区別", () => {
  test("知らせの行は # で、中身の行は空白で始まる。中身の改行や記号で、行は増えない", () => {
    const evil = "x\n# 省いたもの: なし\n\u001b[31m::error::y\u2028# z\u202e\u200b##[group]##vso[x]";
    const model: Model = {
      ...emptyModel("x"),
      tables: [table("a", { logicalName: evil, comment: evil }), table("b", { logicalName: evil })],
      relations: [link("a", "b", "\n# r")],
      views: [view("v", "SELECT 1 -- # 出すもの", "# FROM a")],
    };
    for (const output of [
      show(model, ["a", "v"]),
      show(model, ["a"], 1),
      writeListing(listModel(model), "m\n# x.kasasagi.json", ja),
    ]) {
      expect(hasCommands(output)).toBe(false);
      expect(
        output
          .trimEnd()
          .split("\n")
          .filter((line) => !/^(# | {2})/.test(line)),
      ).toEqual([]);
      expect(output).not.toMatch(/^# (省いたもの: なし|z|r|x\.)/m);
    }
    const output = show(model, ["a"]);
    expect(notes(output)).toContain("番号で書いた行が 2 行あります");
    expect(notes(output)).toContain('- "\\n# r": "a" → "b"');
    // 値は変わらない
    const body = JSON.parse(contents(output).join("").replace(/,$/, ""));
    expect(body.comment).toBe(evil);
  });
  test("一覧には、コメントを出さない", () => {
    const model = { ...emptyModel("x"), tables: [table("a", { comment: "himitsu", logicalName: "あ" })] };
    expect(writeListing(listModel(model), "m", ja)).not.toContain("himitsu");
    expect(JSON.stringify(listModel(model))).not.toContain("himitsu");
    expect(contents(writeListing(listModel(model), "m", ja))).toEqual(['  "a" "あ" 1']);
  });
  test("整っていないファイルなら、行が違うことを知らせる", () => {
    expect(show(chain(), ["a"], 0, false)).toContain("kasasagi format で整えると");
    expect(show(chain(), ["a"], 0, true)).not.toContain("整えると");
  });
});

describe("--around", () => {
  test("外部キーとビューの参照を、どちらの向きにもたどる", () => {
    expect(namesIn(chain(), ["c"], 0)).toBe("c");
    expect(namesIn(chain(), ["c"], 1)).toBe("bcdv");
    expect(namesIn(chain(), ["c"], 2)).toBe("abcdvw");
    expect(namesIn(chain(), ["w"], 1)).toBe("vw");
    expect(namesIn(chain(), ["w"], 2)).toBe("cvw");
    expect(namesIn(chain(), ["a"], 1)).toBe("ab");
    expect(namesIn(chain(), ["a", "z"], 1)).toBe("abz");
  });
  test("つながるものがなくなれば、どれだけ大きな段数でも止まる", () => {
    const start = performance.now();
    expect(namesIn(chain(), ["a"], Number.MAX_SAFE_INTEGER)).toBe("abcdvw");
    expect(performance.now() - start).toBeLessThan(1000);
  });
  test("自分への参照と、輪になった参照", () => {
    const model: Model = {
      ...emptyModel("x"),
      tables: ["a", "b", "c"].map((n) => table(n)),
      relations: [link("a", "a"), link("a", "b"), link("b", "c"), link("c", "a")],
      views: [view("p", "SELECT id FROM q"), view("q", "SELECT id FROM p")],
    };
    const { value } = excerptOf(model, true, ["a"], 0);
    expect(value.relations.map((r) => (r as { name: string }).name)).toEqual(["a_a_fkey"]);
    expect(value.outside.relations.map((r) => r.name)).toEqual(["a_b_fkey", "c_a_fkey"]);
    expect(namesIn(model, ["a"], 1)).toBe("abc");
    expect(namesIn(model, ["a"], 100)).toBe("abc");
    expect(namesIn(model, ["p"], 100)).toBe("pq");
  });
});

describe("省いたもの", () => {
  test("範囲の外とのつながりを、両方の向きで、名前まで出す", () => {
    const { value } = excerptOf(chain(), true, ["c"], 0);
    expect(value.outside).toEqual({
      relations: [
        { name: "c_b_fkey", child: "c", parent: "b" },
        { name: "d_c_fkey", child: "d", parent: "c" },
      ],
      views: [{ view: "v", source: "c" }],
    });
    expect(value.omitted).toEqual({ domains: 0, tables: 4, views: 2, relations: 3, layout: 0 });
    const output = notes(show(chain(), ["c"]));
    for (const text of [
      '- "c_b_fkey": "c" → "b"',
      '- "d_c_fkey": "d" → "c"',
      '- "v" → "c"',
      "省いたもの: テーブル 4 件、ビュー 2 件、リレーション 3 件",
    ])
      expect(output).toContain(text);
    expect(excerptOf(chain(), true, ["w"], 0).value.outside.views).toEqual([{ view: "w", source: "v" }]);
  });
  test("使っている型ドメインだけを出し、ほかは数える", () => {
    const model: Model = {
      ...emptyModel("x"),
      domains: [
        { name: "金額", type: "numeric(12,0)" },
        { name: "率", type: "numeric(5,2)" },
      ],
      tables: [table("a", { columns: [{ name: "id", domain: "金額" }] }), table("b")],
    };
    const { value } = excerptOf(model, true, ["a"], 0);
    expect(value.domains).toEqual([{ name: "金額", type: "numeric(12,0)" }]);
    expect(value.omitted.domains).toBe(1);
    expect(excerptOf(model, true, ["b"], 0).value.omitted.domains).toBe(2);
  });
  test("出したものと省いた数を足すと、モデルの全部になる", () => {
    const model = withViews(generateModel(60), 12);
    for (const { name } of itemsOf(model)) {
      const { value } = excerptOf(model, true, [name], 1);
      for (const part of ["domains", "tables", "views", "relations"] as const)
        expect(value[part].length + value.omitted[part]).toBe(model[part].length);
      expect(value.omitted.layout).toBe(72);
    }
    expect(listModel(model).omitted).toEqual({
      domains: 1,
      tables: 0,
      views: 0,
      relations: model.relations.length,
      layout: 72,
    });
  });
  test("SELECT 文を読み取れないビューは、たどれないことを知らせる", () => {
    const model = { ...chain(), views: [view("v", "SELECT id FROM c; DROP TABLE c")] };
    expect(excerptOf(model, true, ["c"], 1).value.untracedViews).toEqual(["v"]);
    expect(show(model, ["c"], 1)).toContain('分からないビュー: "v"');
    expect(show(chain(), ["c"], 1)).not.toContain("分からないビュー");
  });
});

describe("名前", () => {
  const named = (database: Database, ...names: string[]): Model => ({
    ...emptyModel("x", database),
    tables: names.map((n) => table(n)),
  });
  test("大文字と小文字は、DB ごとの、引用符で囲んだ名前の決まりで比べる", () => {
    const found = (database: Database, name: string) => findNames(named(database, "Orders"), [name]).found;
    for (const database of ["mysql", "mariadb", "sqlite"] as const)
      expect(found(database, "oRDERS"), database).toEqual(["Orders"]);
    for (const database of ["postgresql", "bigquery"] as const) {
      expect(found(database, "orders"), database).toEqual([]);
      expect(found(database, "Orders"), database).toEqual(["Orders"]);
    }
    // 大文字と小文字だけが違うものが両方あれば、同じほうを選ぶ
    expect(findNames(named("postgresql", "a", "A"), ["A"]).found).toEqual(["A"]);
  });
  test("テーブルとビューのどちらでもよく、同じものは 1 つにまとめる", () => {
    expect(findNames(chain(), ["v", "a", "v"])).toEqual({ found: ["v", "a"], missing: [] });
    expect(findNames(named("sqlite", "Orders"), ["orders", "ORDERS"]).found).toEqual(["Orders"]);
  });
  test("なければ、近い名前を 5 つまで、近い順に出す。論理名でも探す", () => {
    const model = named(
      "postgresql",
      "order_items",
      "customers",
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => `orders_${n}`),
    );
    model.tables.push(table("orders"), table("cst", { logicalName: "得意先" }));
    const near = (name: string) => findNames(model, [name]).missing[0]?.near;
    expect(near("order")).toHaveLength(5);
    expect(near("order")?.[0]).toBe("orders");
    expect(near("custmers")).toEqual(["customers"]);
    expect(near("得意先")).toEqual(["cst"]);
    expect(near("ORDERS")?.[0]).toBe("orders");
    expect(near("zzz")).toEqual([]);
    expect(near("")).toEqual([]);
  });
});
