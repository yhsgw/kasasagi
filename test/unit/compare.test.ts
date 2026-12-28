// 2 つのモデルの比べ方。式の細かな比べ方は compare-default.test.ts で確かめる。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { type Comparison, compareModels, type Difference } from "../../src/core/compare/diff.ts";
import { renameCandidates } from "../../src/core/compare/renames.ts";
import { noteText } from "../../src/core/compare/report.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { NOTE_CODES } from "../../src/core/dialects/notes.ts";
import { renameColumn, renameTable } from "../../src/core/edit.ts";
import { parseModel, validateModel } from "../../src/core/file.ts";
import { type Column, type Database, emptyModel, type Model, type Table } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { writtenNotes } from "../notes.ts";

const library = parseModel(
  readFileSync(new URL("../../examples/library-views.kasasagi.json", import.meta.url), "utf8"),
);

const model = (database: Database, parts: Partial<Model>): Model =>
  validateModel({
    ...emptyModel("x", database),
    ...(parts.views?.length ? { formatVersion: 3 } : {}),
    ...parts,
  });
const table = (name: string, columns: (string | Column)[], rest: Partial<Table> = {}): Table => ({
  name,
  columns: columns.map((c) => (typeof c === "string" ? { name: c, type: "integer" } : c)),
  ...rest,
});
const pg = (...tables: Table[]): Model => model("postgresql", { tables });

const brief = ({ differences }: Comparison) =>
  differences.map((d) => `${d.op} ${d.id}${d.certainty === "sure" ? "" : ` (${d.certainty})`}`);
/** DB から取り込んだものと比べる */
const withDatabase = (mine: Model, theirs: Model, more = {}) =>
  compareModels(mine, theirs, { from: "database", ...more });

test("同じモデルに、違いはない", () => {
  for (const from of ["model", "database"] as const) {
    expect(compareModels(library, structuredClone(library), { from })).toMatchObject({
      differences: [],
      notes: [],
      moved: 0,
    });
  }
});

test("追加、削除、変更を分け、どちらが何かを持つ", () => {
  const mine = pg(
    table("a", ["id", "gone", { name: "x", type: "text", default: "'new'" }]),
    table("only_mine", ["id"]),
  );
  const theirs = pg(
    table("a", ["id", "came", { name: "x", type: "varchar(9)", notNull: true, default: "'old'" }]),
    table("only_theirs", ["id"]),
  );
  const found = withDatabase(mine, theirs);
  expect(brief(found)).toEqual([
    "add table:only_theirs",
    "remove table:only_mine",
    "add column:a.came",
    "remove column:a.gone",
    "change column:a.x:type",
    "change column:a.x:notNull",
    "change column:a.x:default",
  ]);
  expect(found.differences.find((d) => d.field === "default")).toEqual({
    id: "column:a.x:default",
    op: "change",
    object: "column",
    table: "a",
    name: "x",
    field: "default",
    mine: "'new'",
    theirs: "'old'",
    certainty: "sure",
    group: "definition",
  } satisfies Difference);
});

describe("違うと出るべき組", () => {
  const base = (): Model =>
    pg(
      table("p", ["id", "a", "b"], {
        primaryKey: { columns: ["id"] },
        uniques: [{ name: "p_ab", columns: ["a", "b"] }],
      }),
      table("c", ["id", "a", "b"], {
        primaryKey: { name: "c_key", columns: ["id"] },
        indexes: [{ name: "c_a", columns: [{ name: "a" }] }],
      }),
    );
  const relation = (rest = {}): Model["relations"][number] => ({
    name: "fk",
    parent: { table: "p", columns: ["id"] },
    child: { table: "c", columns: ["a"] },
    childCardinality: "0..n",
    ...rest,
  });
  const edited = (edit: (m: Model) => void): Model => {
    const m = structuredClone({ ...base(), relations: [relation()] });
    edit(m);
    return validateModel(m);
  };
  const at = (m: Model, i: number) => m.tables[i] as Table;

  test.each<[string, (m: Model) => void, string[]]>([
    [
      "必須",
      (m) => Object.assign(at(m, 1).columns[1] ?? {}, { notNull: true }),
      ["change column:c.a:notNull"],
    ],
    [
      "自動採番",
      (m) => Object.assign(at(m, 1).columns[0] ?? {}, { identity: "always" }),
      ["change column:c.id:identity"],
    ],
    [
      "主キーのカラム",
      (m) => Object.assign(at(m, 1), { primaryKey: { name: "c_key", columns: ["id", "a"] } }),
      ["change column:c.a:notNull", "change primaryKey:c"],
    ],
    [
      "主キーの順",
      (m) =>
        Object.assign(at(m, 0), {
          primaryKey: { columns: ["id"] },
          uniques: [{ name: "p_ab", columns: ["b", "a"] }],
        }),
      ["change unique:p.p_ab"],
    ],
    [
      "主キーの名前",
      (m) => Object.assign(at(m, 1), { primaryKey: { columns: ["id"] } }),
      ["change primaryKey:c:name"],
    ],
    [
      "主キーなし",
      (m) => Object.assign(at(m, 1), { primaryKey: undefined }),
      ["change column:c.id:notNull", "remove primaryKey:c"],
    ],
    [
      "インデックスのカラム",
      (m) => Object.assign(at(m, 1), { indexes: [{ name: "c_a", columns: [{ name: "b" }] }] }),
      ["change index:c.c_a"],
    ],
    [
      "インデックスの向き",
      (m) => Object.assign(at(m, 1), { indexes: [{ name: "c_a", columns: [{ name: "a", order: "desc" }] }] }),
      ["change index:c.c_a"],
    ],
    [
      "インデックスのユニーク",
      (m) => Object.assign(at(m, 1), { indexes: [{ name: "c_a", unique: true, columns: [{ name: "a" }] }] }),
      ["change index:c.c_a"],
    ],
    [
      "ユニーク制約とユニークなインデックス",
      (m) =>
        Object.assign(at(m, 0), {
          uniques: undefined,
          indexes: [{ name: "p_ab", unique: true, columns: [{ name: "a" }, { name: "b" }] }],
        }),
      ["change unique:p.p_ab"],
    ],
    [
      "外部キーの動作",
      (m) => Object.assign(m, { relations: [relation({ onDelete: "cascade" })] }),
      ["change relation:c.fk"],
    ],
    [
      "外部キーの NO ACTION と RESTRICT",
      (m) => Object.assign(m, { relations: [relation({ onDelete: "restrict" })] }),
      ["change relation:c.fk"],
    ],
    [
      "外部キーの子のカラム",
      (m) => Object.assign(m, { relations: [relation({ child: { table: "c", columns: ["b"] } })] }),
      ["change relation:c.fk"],
    ],
    ["外部キーなし", (m) => Object.assign(m, { relations: [] }), ["remove relation:c.fk"]],
    ["論理名", (m) => Object.assign(at(m, 0), { logicalName: "親" }), ["change table:p:description"]],
    ["カラムの順", (m) => at(m, 0).columns.reverse(), ["change table:p:columnOrder"]],
  ])("%s", (_title, edit, expected) => {
    expect(
      brief(
        withDatabase(
          edited(() => undefined),
          edited(edit),
        ),
      ),
    ).toEqual(expected);
  });
});

test("DB で同じ意味になるものは、違いにしない", () => {
  const mine = pg(
    table(
      "a",
      [
        { name: "id", type: "serial" },
        { name: "x", type: "character varying(9)", default: "NULL" },
      ],
      {
        primaryKey: { name: "a_pkey", columns: ["id"] },
        indexes: [{ name: "i", columns: [{ name: "x", order: "asc" }] }],
      },
    ),
    table("b", ["id"]),
  );
  const theirs = pg(
    table("b", ["id"]),
    table(
      "a",
      [
        { name: "id", type: "serial", notNull: true },
        { name: "x", type: "varchar(9)" },
      ],
      {
        primaryKey: { columns: ["id"] },
        indexes: [{ name: "i", columns: [{ name: "x" }] }],
      },
    ),
  );
  expect(brief(withDatabase(mine, theirs))).toEqual([]);
});

describe("MySQL と MariaDB", () => {
  const child = (name: string, more: Partial<Table> = {}): Model["tables"] => [
    table("p", ["id"], { primaryKey: { columns: ["id"] } }),
    table("c", ["id", name], more),
  ];
  const relations = (rest = {}): Model["relations"] => [
    {
      name: "fk",
      parent: { table: "p", columns: ["id"] },
      child: { table: "c", columns: ["p_id"] },
      childCardinality: "0..n",
      ...rest,
    },
  ];

  test("外部キーのためのインデックスと、RESTRICT の書き方は比べない", () => {
    const indexes = [{ name: "p_id", columns: [{ name: "p_id" }] }];
    for (const database of ["mysql", "mariadb"] as const) {
      const mine = model(database, { tables: child("p_id"), relations: relations({ onDelete: "restrict" }) });
      const theirs = model(database, { tables: child("p_id", { indexes }), relations: relations() });
      expect(brief(withDatabase(mine, theirs))).toEqual([]);
      expect(brief(withDatabase(theirs, mine))).toEqual([]);
      // 外部キーがなければ、普通のインデックス
      expect(brief(withDatabase({ ...mine, relations: [] }, { ...theirs, relations: [] }))).toEqual([
        "add index:c.p_id",
      ]);
    }
  });

  test("ユニーク制約とユニークなインデックス、serial の書き方は、同じもの", () => {
    const mine = model("mysql", {
      tables: [
        table("a", [{ name: "id", type: "serial" }, "x"], {
          indexes: [{ name: "u", unique: true, columns: [{ name: "x" }] }],
        }),
      ],
    });
    const theirs = model("mysql", {
      tables: [
        table("a", [{ name: "id", type: "bigint unsigned", notNull: true, identity: "byDefault" }, "x"], {
          uniques: [
            { name: "id", columns: ["id"] },
            { name: "u", columns: ["x"] },
          ],
        }),
      ],
    });
    expect(brief(withDatabase(mine, theirs))).toEqual([]);
  });

  test("大文字と小文字だけが違う名前は、同じものとして要確認にする", () => {
    const mine = model("mysql", { tables: [table("Orders", ["Id"])] });
    const theirs = model("mysql", { tables: [table("orders", ["id"])] });
    expect(brief(withDatabase(mine, theirs))).toEqual([
      "rename table:Orders:name (review)",
      "rename column:Orders.Id:name (review)",
    ]);
    // PostgreSQL では、別のもの
    expect(brief(withDatabase(pg(table("Orders", ["id"])), pg(table("orders", ["id"]))))).toEqual([
      "add table:orders",
      "remove table:Orders",
    ]);
  });
});

test("制約とインデックスは、中身が同じ組が 1 つだけなら、名前の違いとして出す", () => {
  const mine = pg(table("a", ["x", "y"], { indexes: [{ name: "old", columns: [{ name: "x" }] }] }));
  const theirs = pg(table("a", ["x", "y"], { indexes: [{ name: "new", columns: [{ name: "x" }] }] }));
  expect(brief(withDatabase(mine, theirs))).toEqual(["rename index:a.old:name"]);
  const twice = pg(
    table("a", ["x", "y"], {
      indexes: [
        { name: "n1", columns: [{ name: "x" }] },
        { name: "n2", columns: [{ name: "x" }] },
      ],
    }),
  );
  expect(brief(withDatabase(mine, twice))).toEqual([
    "add index:a.n1",
    "add index:a.n2",
    "remove index:a.old",
  ]);
});

describe("ビュー", () => {
  const view = (sql: string, rest = {}) => ({
    name: "v",
    sql: sql.split("\n"),
    columns: [{ name: "id" }],
    ...rest,
  });
  const using = (database: Database, v: Model["views"][number]) =>
    model(database, { tables: [table("t", ["id", { name: "a", type: "text" }])], views: [v] });
  const pair = (database: Database, a: string, b: string) =>
    withDatabase(using(database, view(a)), using(database, view(b))).differences;

  test("文が違えば、書き直す DB では要確認にする。書き方だけの違いに見えれば、そう添える", () => {
    const [d] = pair(
      "postgresql",
      "select id from t where a = 'x' or a = 'y' and id = 1",
      " SELECT id\n FROM t\n WHERE ((a = 'x'::text) OR ((a = 'y'::text) AND (id = 1)))",
    );
    expect(d).toMatchObject({ id: "view:v:sql", certainty: "review", likelySame: true });
    // 意味の違う文も、同じように見えることがある。だから「同じ」とは言わない
    expect(
      pair(
        "postgresql",
        "select id from t where a = 'x' or a = 'y' and id = 1",
        "select id from t where (a = 'x' or a = 'y') and id = 1",
      )[0],
    ).toMatchObject({ certainty: "review", likelySame: true });
    const [other] = pair("postgresql", "select id from t", "select id from t where id = 1");
    expect(other).toMatchObject({ certainty: "review" });
    expect(other).not.toHaveProperty("likelySame");
  });

  test("書いたまま残す DB では、空白とコメントのほかが違えば、違いとする", () => {
    expect(pair("sqlite", "select id from t", "SELECT id -- 番号\n  FROM t")).toEqual([]);
    expect(pair("sqlite", "select id from t", "select id from t where id = 1")).toMatchObject([
      { certainty: "sure" },
    ]);
    expect(pair("bigquery", "SELECT id FROM d.t", "SELECT id FROM d.T")).toMatchObject([
      { certainty: "review" },
    ]);
  });

  test("文のほかは、確実に比べる", () => {
    const found = withDatabase(
      using("postgresql", view("select id from t", { security: "invoker" })),
      using("postgresql", view("select id from t", { columns: [{ name: "id2" }], checkOption: "local" })),
    );
    expect(brief(found)).toEqual([
      "change view:v:security",
      "change view:v:checkOption",
      "change view:v:columns",
    ]);
  });

  test("中身を入れたかどうかは、DB とは比べない", () => {
    const [a, b] = [
      view("select id from t", { materialized: true, noData: true }),
      view("select id from t", { materialized: true }),
    ];
    expect(brief(withDatabase(using("postgresql", a), using("postgresql", b)))).toEqual([]);
    expect(brief(compareModels(using("postgresql", a), using("postgresql", b), { from: "model" }))).toEqual([
      "change view:v:noData",
    ]);
  });

  test("MySQL のビューの説明は DB に残らないので、比べない", () => {
    const mine = using("mysql", view("select id from t", { logicalName: "一覧" }));
    expect(brief(withDatabase(mine, using("mysql", view("select id from t"))))).toEqual([]);
    expect(brief(compareModels(mine, using("mysql", view("select id from t")), { from: "model" }))).toEqual([
      "change view:v:description",
    ]);
  });
});

describe("取り込みで図にできなかったもの", () => {
  test("同じ名前のものを「ない」と断定しない", () => {
    const mine = pg(
      table("t", ["id", { name: "d", type: "text", default: "'x'" }], {
        indexes: [{ name: "i", columns: [{ name: "id" }] }],
      }),
      table("ghost", ["id"]),
    );
    const theirs = pg(table("t", ["id", { name: "d", type: "text" }]));
    const skipped = [
      { code: "index", name: "i", detail: "部分インデックス: CREATE INDEX i …" },
      { code: "table", name: "ghost", detail: "名前を扱えません" },
      { code: "generated", name: "t.d", detail: "GENERATED ALWAYS AS (1)" },
      { code: "check", name: "t.c", detail: "CHECK (id > 0)" },
    ] as const;
    const found = withDatabase(mine, theirs, { skipped });
    expect(brief(found)).toEqual([
      "remove table:ghost (unreadable)",
      "change column:t.d:default (unreadable)",
      "remove index:t.i (unreadable)",
    ]);
    // 理由として使ったものは、もう一度は出さない
    expect(found.differences.map((d) => d.because && noteText(d.because).detail)).toEqual([
      "名前を扱えません",
      "GENERATED ALWAYS AS (1)",
      "部分インデックス: CREATE INDEX i …",
    ]);
    expect(writtenNotes(found.notes)).toEqual([
      {
        id: "note:check:t.c",
        code: "check",
        kind: "CHECK 制約",
        name: "t.c",
        detail: "CHECK (id > 0)",
        review: true,
      },
    ]);
  });

  test("版の注意、作成者、パーティションの一つ一つは、確認を求めない。作成者の名前は出さない", () => {
    const skipped = [
      { code: "databaseVersion", name: "12.0", detail: "確かめていない版" },
      { code: "definer", name: "admin@%", detail: "DEFINER は取り込みません" },
      { code: "partition", name: "logs_1", detail: "" },
      { code: "trigger", name: "t.a", detail: "" },
    ] as const;
    const { notes } = withDatabase(pg(), pg(), { skipped });
    expect(notes.map((n) => [n.id, n.review])).toEqual([
      ["note:databaseVersion:12.0", false],
      ["note:definer", false],
      ["note:partition:logs_1", false],
      ["note:trigger:t.a", true],
    ]);
    expect(JSON.stringify(notes)).not.toContain("admin");
  });

  test("識別子は重ならない", () => {
    const codes = NOTE_CODES;
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^[a-z][A-Za-z]+$/);
    // PostgreSQL の一部の種類は SQL の中に書いてあり、型検査では付け忘れに気づけない
    const source = readFileSync(new URL("../../src/server/import/postgresql.ts", import.meta.url), "utf8");
    const others = source.match(/const others = [\s\S]*?\n {2}\);/)?.[0] ?? "";
    const kinds = [...others.matchAll(/(?:select|then|else) '([^']+)'/g)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThan(8);
    expect(kinds.filter((k) => !NOTE_CODES.some((c) => c === k))).toEqual([]);
  });
});

test("権限が足りないかもしれないときは、「モデルだけにある」と断定しない", () => {
  const mine = model("mysql", {
    tables: [
      table("t", ["id", "x"], { indexes: [{ name: "i", columns: [{ name: "id" }, { name: "x" }] }] }),
      table("u", ["id"]),
    ],
  });
  const theirs = model("mysql", {
    tables: [table("t", ["id", "y"], { indexes: [{ name: "i", columns: [{ name: "id" }] }] })],
  });
  const found = withDatabase(mine, theirs, { partial: true });
  expect(brief(found)).toEqual([
    "remove table:u (unreadable)",
    "add column:t.y",
    "remove column:t.x (unreadable)",
    "change index:t.i (unreadable)",
  ]);
  expect(found.differences.filter((d) => d.certainty === "unreadable").every((d) => d.hidden)).toBe(true);
});

describe("モデルどうし", () => {
  test("型ドメイン、多重度、配置も比べる。DB とは比べない", () => {
    const theirs = structuredClone(library);
    const [r] = theirs.relations;
    if (r) r.childCardinality = "1..n";
    const [name] = Object.keys(theirs.layout);
    theirs.layout[name as string] = { x: 1, y: 2 };
    theirs.domains.push({ name: "新しい型", type: "text" });
    const found = compareModels(library, theirs, { from: "model" });
    expect(brief(found)).toEqual([
      "add domain:新しい型",
      `change relation:${r?.child.table}.${r?.name}:childCardinality`,
    ]);
    expect(found.differences.every((d) => d.group === "modelOnly")).toBe(true);
    expect(found.moved).toBe(1);
    expect(withDatabase(library, theirs)).toMatchObject({ differences: [], notes: [], moved: 0 });
  });

  test("型ドメインの型を変えたら、使っているカラムの数だけ繰り返さない", () => {
    const theirs = structuredClone(library);
    const [d] = theirs.domains;
    if (d) d.type = "bigint";
    expect(brief(compareModels(library, theirs, { from: "model" }))).toEqual([
      `change domain:${d?.name}:type`,
    ]);
  });
});

test("独自の型のスキーマの名前は、あってもなくても同じ", () => {
  const of = (type: string, value: string, schema?: string) => ({
    ...pg(table("a", [{ name: "x", type, default: value }])),
    ...(schema === undefined ? {} : { schema }),
  });
  expect(
    brief(withDatabase(of("mood", "'good'"), of("public.mood", "'good'::public.mood", "public"))),
  ).toEqual([]);
  expect(brief(withDatabase(of("mood", "'good'", "app"), of("app.mood", "'good'::app.mood", "app")))).toEqual(
    [],
  );
  expect(brief(withDatabase(of("other.mood", "'good'"), of("public.mood", "'bad'::public.mood")))).toEqual([
    "change column:a.x:type",
    expect.stringContaining("change column:a.x:default"),
  ]);
});

test("別の種類の DB どうしは比べない", () => {
  expect(() =>
    compareModels(emptyModel("a", "mysql"), emptyModel("a", "mariadb"), { from: "model" }),
  ).toThrow(/種類/);
});

describe("改名", () => {
  const renamed = () => renameColumn(renameTable(library, "books", "titles"), "titles", "title", "heading");
  const plain = (m: Model): Model => ({ ...m, views: [] });

  test("決めるまでは、追加と削除のまま。決めると、付いてくるものは違いにならない", () => {
    const [mine, theirs] = [plain(library), plain(renamed())];
    const before = brief(withDatabase(mine, theirs));
    expect(before).toContain("add table:titles");
    expect(before).toContain("remove table:books");
    const renames = {
      tables: new Map([["books", "titles"]]),
      columns: new Map([["books", new Map([["title", "heading"]])]]),
    };
    const after = withDatabase(mine, theirs, { renames });
    expect(brief(after)).toEqual(["rename table:books:name", "rename column:books.title:name"]);
    expect(after.differences.every((d) => d.certainty === "sure")).toBe(true);
  });

  test("候補を根拠と一緒に出す。関係のない組は出さない", () => {
    const [mine, theirs] = [plain(library), plain(renamed())];
    expect(renameCandidates(mine, theirs, withDatabase(mine, theirs))).toMatchObject([
      { object: "table", mine: "books", theirs: "titles" },
    ]);
    const renames = { tables: new Map([["books", "titles"]]), columns: new Map() };
    expect(renameCandidates(mine, theirs, withDatabase(mine, theirs, { renames }), renames)).toEqual([
      {
        object: "column",
        table: "books",
        mine: "title",
        theirs: "heading",
        reasons: expect.arrayContaining(["sameType", "samePosition"]),
      },
    ]);
    const other = pg(table("a", ["id", { name: "memo", type: "text" }]));
    const moved = pg(table("a", ["id", "count"]));
    expect(renameCandidates(other, moved, withDatabase(other, moved))).toEqual([]);
  });

  test("似たテーブルが多くても、時間がかからない", () => {
    const mine = generateModel(1000);
    let theirs = mine;
    const names = new Map(mine.tables.map((t) => [t.name, `x_${t.name}`]));
    const to = (n: string) => names.get(n) as string;
    theirs = {
      ...mine,
      layout: {},
      tables: mine.tables.map((t) => ({ ...t, name: to(t.name) })),
      relations: mine.relations.map((r) => ({
        ...r,
        parent: { ...r.parent, table: to(r.parent.table) },
        child: { ...r.child, table: to(r.child.table) },
      })),
    };
    const started = performance.now();
    const found = withDatabase(mine, theirs);
    const candidates = renameCandidates(mine, theirs, found);
    // 上限がないと 90 万件を超え、15 秒かかった
    expect(candidates.length).toBeLessThanOrEqual(3000);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

test("id は、点や空白を含む名前でも重ならない", () => {
  const ids = (t: Table) => withDatabase(pg(), pg(t)).differences.map((d) => d.id);
  expect(ids(table("a.b", []))).toEqual(['table:"a.b"']);
  expect(ids(table("注文", []))).toEqual(["table:注文"]);
  const mine = pg(table("a.b", []), table("a", []));
  const theirs = pg(table("a.b", ["c"]), table("a", ["b.c"]));
  expect(brief(withDatabase(mine, theirs))).toEqual(['add column:"a.b".c', 'add column:a."b.c"']);
});

test("比べても、もとのモデルは変わらない", () => {
  const [mine, theirs] = [structuredClone(library), structuredClone(renameTable(library, "books", "titles"))];
  const before = JSON.stringify([mine, theirs]);
  renameCandidates(mine, theirs, withDatabase(mine, theirs));
  expect(JSON.stringify([mine, theirs])).toBe(before);
  expect(generateDdl(mine)).toBe(generateDdl(library));
});

// 表示の言葉を直したときに、うっかり指紋の側も直さないように
test("指紋に使う文と表示の文は、互いに読み込まない", () => {
  const source = (path: string) => readFileSync(new URL(`../../src/core/${path}`, import.meta.url), "utf8");
  expect(source("compare/fingerprint-text.ts")).not.toMatch(/from ".*note-text/);
  expect(source("dialects/note-text.ts")).not.toMatch(/from ".*fingerprint/);
});
