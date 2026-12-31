// MySQL のモデルの見本。PostgreSQL の見本から作れるものは、型だけを置き換えて使う。
import { type Column, emptyModel, type Model, type Table } from "../src/core/model.ts";

const TYPES: [RegExp, string][] = [
  [/^timestamptz$/, "datetime(6)"],
  [/^numeric/, "decimal"],
  [/^integer$/, "int"],
  [/^bigserial$/, "bigint"],
  [/^uuid$/, "char(36)"],
  [/^text$/, "varchar(200)"],
];

const typeOf = (type: string) => TYPES.reduce((t, [from, to]) => t.replace(from, to), type);

/** 型の名前と、自動採番、現在時刻の書き方を MySQL のものにする */
export function forMysql(model: Model): Model {
  const column = (c: Column): Column => ({
    ...c,
    type: c.type && typeOf(c.type),
    identity: c.identity && "byDefault",
    default: c.default?.replace(/^now\(\)$/, "CURRENT_TIMESTAMP(6)"),
  });
  return {
    ...model,
    formatVersion: 2,
    database: "mysql",
    schema: undefined,
    domains: model.domains.map((d) => ({ ...d, type: typeOf(d.type) })),
    tables: model.tables.map((t) => ({ ...t, columns: t.columns.map(column) })),
  };
}

/** 予約語、記号、日本語、複合キー、自己参照、いろいろな型とデフォルトを含む。値は MySQL が返す形で書く */
export function trickyMysql(schema?: string): Model {
  return {
    ...emptyModel("tricky", "mysql"),
    ...(schema === undefined ? {} : { schema }),
    tables: [
      {
        name: "order",
        logicalName: "注文 '引用符' \\ と \"記号\"",
        comment: "1 行目\n2 行目 'x'; -- コメントではない\n\n空行のあと \\",
        columns: [
          {
            name: "select",
            logicalName: "番号",
            type: "bigint unsigned",
            notNull: true,
            identity: "byDefault",
          },
          { name: "Mixed Case", type: "varchar(20)", notNull: true, comment: "論理名なし" },
          { name: "quote`d", type: "decimal(12,2)", default: "0" },
          { name: "金額", type: "decimal(12,0)", notNull: true },
          { name: "state", type: "enum('a','b c','it''s')", notNull: true, default: "'it''s'" },
          { name: "tags", type: "set('x','y')" },
          { name: "at", type: "datetime(3)", notNull: true, default: "CURRENT_TIMESTAMP(3)" },
          { name: "price$", type: "double" },
          { name: "manager", type: "bigint unsigned" },
        ],
        primaryKey: { columns: ["select"] },
        uniques: [
          { name: "order_uk", columns: ["Mixed Case", "金額"] },
          { name: "shared", columns: ["manager"] },
        ],
        indexes: [
          { name: "Order Idx", columns: [{ name: "at", order: "desc" }, { name: "quote`d" }] },
          {
            name: "order_unique_idx",
            unique: true,
            columns: [{ name: "金額", order: "desc" }, { name: "at" }],
          },
        ],
      },
      {
        name: "明細",
        logicalName: "注文明細",
        columns: [
          { name: "order", type: "bigint unsigned", notNull: true },
          { name: "no", type: "int", notNull: true },
          { name: "code", type: "char(3)", default: "'a\\\\b'" },
          { name: "flag", type: "boolean", notNull: true, default: "true" },
          { name: "bits", type: "bit(3)", default: "b'101'" },
          { name: "raw", type: "varbinary(16)" },
          { name: "empty", type: "varchar(10)", notNull: true, default: "''" },
          { name: "day", type: "date", default: "'2020-01-02'" },
        ],
        primaryKey: { columns: ["order", "no"] },
        indexes: [{ name: "shared", columns: [{ name: "code" }] }],
      },
      {
        name: "shipments",
        columns: [
          { name: "id", type: "int", notNull: true, identity: "byDefault" },
          { name: "o", type: "bigint unsigned" },
          { name: "n", type: "int" },
          { name: "u", type: "char(36)", default: "uuid()" },
          { name: "body", type: "text", default: "'it''s'" },
          { name: "data", type: "json", default: "json_object()" },
          { name: "total", type: "int", default: "(1 + 2)" },
          { name: "previous", type: "int" },
          {
            name: "touched",
            type: "timestamp",
            notNull: true,
            default: "CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP",
          },
          { name: "seen", type: "timestamp" },
        ],
        primaryKey: { columns: ["id"] },
      },
      { name: "no_key", columns: [{ name: "x", type: "longtext" }] },
    ],
    relations: [
      {
        name: "self",
        parent: { table: "order", columns: ["select"] },
        child: { table: "order", columns: ["manager"] },
        childCardinality: "0..1",
        onDelete: "setNull",
      },
      {
        name: "meisai_fk",
        parent: { table: "order", columns: ["select"] },
        child: { table: "明細", columns: ["order"] },
        childCardinality: "0..n",
        onDelete: "cascade",
        onUpdate: "cascade",
      },
      {
        name: "composite",
        parent: { table: "明細", columns: ["order", "no"] },
        child: { table: "shipments", columns: ["o", "n"] },
        childCardinality: "0..n",
        onDelete: "restrict",
      },
      {
        name: "previous",
        parent: { table: "shipments", columns: ["id"] },
        child: { table: "shipments", columns: ["previous"] },
        childCardinality: "0..n",
      },
    ],
  };
}

const column = (type: string, more: Partial<Column> = {}): Column => ({ name: "c", type, ...more });
const table = (...columns: Column[]) => ({ name: "t", columns });
const LONG = "あ".repeat(51);

/** キーと並びが違っても、インデックスがあるので、MariaDB だけが受け付ける参照先 */
export const INDEXED_PARENTS: [string, Partial<Model>][] = [
  ["同じ並びのインデックスがある参照先", compositeReference("ba", { primary: "ab", indexes: ["ba"] })],
  [
    "後ろに主キーが続くインデックスのある参照先",
    compositeReference("cab", { primary: "abc", indexes: ["c"] }),
  ],
];

/** 検査がエラーにする設計。MySQL も断ることを、本物で確かめる */
export const REJECTED: [string, Partial<Model>][] = [
  ["カラムがない", { tables: [table()] }],
  ["整数でない自動採番", { tables: [{ ...table(column("text", { identity: "byDefault" })) }] }],
  ["キーのない自動採番", { tables: [table(column("int", { identity: "byDefault" }))] }],
  [
    "自動採番とデフォルト",
    {
      tables: [
        { ...table(column("int", { identity: "byDefault", default: "1" })), primaryKey: { columns: ["c"] } },
      ],
    },
  ],
  ["serial とデフォルト", { tables: [table(column("serial", { default: "1" }))] }],
  ["2 つの自動採番", { tables: [table(column("serial"), { ...column("serial"), name: "d" })] }],
  ["長さのない varchar", { tables: [table(column("varchar"))] }],
  ["長すぎる varchar", { tables: [table(column("varchar(16384)"))] }],
  ["長すぎる char", { tables: [table(column("char(256)"))] }],
  ["桁の多い decimal", { tables: [table(column("decimal(66,0)"))] }],
  ["小数の多い decimal", { tables: [table(column("decimal(3,4)"))] }],
  ["桁の多い datetime", { tables: [table(column("datetime(7)"))] }],
  ["閉じない括弧", { tables: [table(column("varchar(10"))] }],
  ["括弧の付いた date", { tables: [table(column("date(3)"))] }],
  ["ほかの DB の型", { tables: [table(column("timestamptz"))] }],
  ["符号なしの date", { tables: [table(column("date unsigned"))] }],
  ["値のない enum", { tables: [table(column("enum"))] }],
  [
    "text の主キー",
    { tables: [{ ...table(column("text", { notNull: true })), primaryKey: { columns: ["c"] } }] },
  ],
  [
    "大きすぎるキー",
    { tables: [{ ...table(column("varchar(769)")), uniques: [{ name: "u", columns: ["c"] }] }] },
  ],
  ["長すぎる行", { tables: [table(column("varchar(16383)"), { ...column("varchar(16383)"), name: "d" })] }],
  ["長い日本語のテーブル名", { tables: [{ ...table(column("int")), name: LONG }] }],
  ["長い名前", { tables: [{ ...table({ ...column("int"), name: "a".repeat(65) }) }] }],
  ["長いコメント", { tables: [table(column("int", { comment: "あ".repeat(1024) }))] }],
  ["長い表のコメント", { tables: [{ ...table(column("int")), comment: "あ".repeat(2048) }] }],
  ["大文字と小文字だけが違うカラム", { tables: [table(column("int"), { ...column("int"), name: "C" })] }],
  [
    "インデックスの名前の重複",
    {
      tables: [
        {
          ...table(column("int")),
          uniques: [{ name: "x", columns: ["c"] }],
          indexes: [{ name: "X", columns: [{ name: "c" }] }],
        },
      ],
    },
  ],
  [
    "PRIMARY という名前",
    { tables: [{ ...table(column("int")), indexes: [{ name: "primary", columns: [{ name: "c" }] }] }] },
  ],
  ["整数の ON UPDATE", { tables: [table(column("int", { default: "1 ON UPDATE CURRENT_TIMESTAMP" }))] }],
  [
    "ON UPDATE の桁数の違い",
    {
      tables: [table(column("datetime(3)", { default: "CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP" }))],
    },
  ],
  ...(
    [
      ["int と bigint の参照", "bigint", "int"],
      ["符号の違う参照", "bigint unsigned", "bigint"],
      ["型の違う参照", "varchar(10)", "int"],
    ] as const
  ).map(([title, parent, child]): [string, Partial<Model>] => [title, reference(parent, child)]),
  [
    "ユニークでない参照先",
    {
      ...reference("int", "int"),
      tables: reference("int", "int").tables?.map((t) => ({ ...t, primaryKey: undefined })),
    },
  ],
  ["必須のカラムを空にする", reference("int", "int", { onDelete: "setNull" }, { notNull: true })],
  ["自分自身を参照するカラム", selfReference(["a"], ["a"], [["a"]])],
  ["自分自身を参照するカラムの組", selfReference(["a", "b"], ["a", "b"], [["a", "b"]])],
  [
    "自分自身を参照するカラムと、並びの違うユニーク制約",
    selfReference(
      ["a", "b"],
      ["a", "b"],
      [
        ["a", "b"],
        ["b", "a"],
      ],
    ),
  ],
  [
    "自分自身を参照するカラムの serial",
    {
      tables: serialReference().tables?.slice(0, 1),
      relations: [
        {
          name: "fk",
          parent: { table: "p", columns: ["n"] },
          child: { table: "p", columns: ["n"] },
          childCardinality: "0..n",
        },
      ],
    },
  ],
  [
    "serial を含む、カラムの組への参照",
    {
      ...serialReference(),
      relations: [
        {
          name: "fk",
          parent: { table: "p", columns: ["id", "n"] },
          child: { table: "t", columns: ["id", "p_n"] },
          childCardinality: "0..n",
        },
      ],
    },
  ],
  ["主キーと並びの違う参照先", compositeReference("ba", { primary: "ab" })],
  ["ユニーク制約と並びの違う参照先", compositeReference("ba", { uniques: ["ab"] })],
  ["ユニークなインデックスと並びの違う参照先", compositeReference("ba", { uniqueIndexes: ["aB"] })],
  ["後ろの 2 つだけ並びの違う参照先", compositeReference("acb", { primary: "abc" })],
  [
    "空にできるユニーク制約と、並びの違う参照先",
    compositeReference("ba", { uniques: ["ab"], indexes: ["b"], nullable: true }),
  ],
  ...INDEXED_PARENTS,
];

/** 検査が通す設計。MySQL も受け付けることを、本物で確かめる */
export const ACCEPTED: [string, Partial<Model>][] = [
  [
    "上限の長さの名前",
    { tables: [{ ...table({ ...column("int"), name: "あ".repeat(64) }), name: "あ".repeat(50) }] },
  ],
  ["記号の入った名前", { tables: [{ ...table({ ...column("int"), name: "a`b;--" }), name: "a.b/c `x`" }] }],
  [
    "上限の大きさのキー",
    { tables: [{ ...table(column("varchar(768)")), uniques: [{ name: "u", columns: ["c"] }] }] },
  ],
  ["serial", { tables: [table(column("serial"))] }],
  ["長さの違う文字の参照", reference("varchar(20)", "varchar(10)")],
  ["char と varchar の参照", reference("char(10)", "varchar(20)")],
  ["桁数の違う datetime の参照", reference("datetime(3)", "datetime")],
  ["桁数の違う decimal の参照", reference("decimal(10,2)", "decimal(12,0)")],
  ["符号の違う decimal の参照", reference("decimal(10,2) unsigned", "decimal(10,2)")],
  ["serial への参照", reference("serial", "bigint unsigned")],
  ["主キーではない serial への参照", serialReference()],
  ["必須も指定した、大文字の SERIAL への参照", serialReference({ type: "SERIAL", notNull: true })],
  ["主キーのないテーブルの serial への参照", serialReference({}, { primaryKey: undefined })],
  [
    "ただのインデックスもある serial への参照",
    serialReference({}, { indexes: [{ name: "i", columns: [{ name: "n" }] }] }),
  ],
  [
    "型ドメインの serial への参照",
    { ...serialReference({ type: undefined, domain: "号" }), domains: [{ name: "号", type: "serial" }] },
  ],
  [
    "同じテーブルの serial への参照",
    {
      tables: serialReference().tables?.slice(0, 1),
      relations: [
        {
          name: "fk",
          parent: { table: "p", columns: ["n"] },
          child: { table: "p", columns: ["other"] },
          childCardinality: "0..n",
        },
      ],
    },
  ],
  ["boolean と tinyint の参照", reference("boolean", "tinyint")],
  ["SET DEFAULT", reference("int", "int", { onDelete: "setDefault" })],
  ...[
    "NOW()",
    "now( )",
    "localtimestamp",
    "'2020-01-01'",
    "(now() + interval 1 day)",
    "(1) + (2)",
    "null",
  ].map((value): [string, Partial<Model>] => [
    `datetime のデフォルト ${value}`,
    { tables: [table(column("datetime", { default: value }))] },
  ]),
  ...["'a' 'b'", "concat('(', ')')", "('a)')", "'it\\'s'", "'x' -- y"]
    .slice(1, 4)
    .map((value): [string, Partial<Model>] => [
      `文字のデフォルト ${value}`,
      { tables: [table(column("varchar(99)", { default: value }))] },
    ]),
  ["親と一部だけ同じカラムの、同じテーブルへの参照", selfReference(["a", "c"], ["a", "b"], [["a", "b"]])],
  ["同じテーブルの別のカラムへの参照", selfReference(["b"], ["a"], [["a"]])],
  ["並びを入れ替えた、自分自身への参照", selfReference(["b", "a"], ["a", "b"], [["a", "b"]])],
  ["同じカラムのユニーク制約もある、自分自身への参照", selfReference(["a"], ["a"], [["a"], ["a"]])],
  ["主キーと同じ並びの参照先", compositeReference("ba", { primary: "ba" })],
  [
    "並びの違う主キーと、同じ並びのユニーク制約",
    compositeReference("ba", { primary: "ab", uniques: ["ba"] }),
  ],
  [
    "並びの違う主キーと、同じ並びのユニークなインデックス",
    compositeReference("cab", { primary: "abc", uniqueIndexes: ["CaB"] }),
  ],
];

/** 親のキーとインデックス。1 文字が 1 つのカラムで、大文字は降順 */
export interface ParentKeys {
  primary?: string;
  uniques?: string[];
  uniqueIndexes?: string[];
  indexes?: string[];
  nullable?: boolean;
}

/** カラムの組への参照。parent は参照先の並び */
export function compositeReference(parent: string, keys: ParentKeys): Partial<Model> {
  const index = (prefix: string, unique?: true) => (columns: string, i: number) => ({
    name: `${prefix}${i}`,
    ...(unique ? { unique } : {}),
    columns: [...columns].map((c) => ({
      name: c.toLowerCase(),
      ...(c < "a" ? { order: "desc" as const } : {}),
    })),
  });
  return {
    tables: [
      {
        name: "p",
        columns: [..."abc"].map((name) => ({ name, type: "int", notNull: keys.nullable ? undefined : true })),
        primaryKey: keys.primary === undefined ? undefined : { columns: [...keys.primary] },
        uniques: keys.uniques?.map((columns, i) => ({ name: `u${i}`, columns: [...columns] })),
        indexes: [
          ...(keys.uniqueIndexes ?? []).map(index("ui", true)),
          ...(keys.indexes ?? []).map(index("i")),
        ],
      },
      { name: "t", columns: [..."xyz"].map((name) => ({ name, type: "int" })) },
    ],
    relations: [
      {
        name: "f",
        parent: { table: "p", columns: [...parent] },
        child: { table: "t", columns: [..."xyz"].slice(0, parent.length) },
        childCardinality: "0..n",
      },
    ],
  };
}

/** 1 つのテーブルの中の参照。keys は、主キーと、あればユニーク制約 */
export function selfReference(
  child: string[],
  parent: string[],
  [primary, ...uniques]: string[][],
): Partial<Model> {
  return {
    tables: [
      {
        name: "t",
        columns: ["a", "b", "c"].map((name) => ({ name, type: "int", notNull: true })),
        primaryKey: { columns: primary as string[] },
        uniques: uniques.map((columns, i) => ({ name: `u${i}`, columns })),
      },
    ],
    relations: [
      {
        name: "f",
        parent: { table: "t", columns: parent },
        child: { table: "t", columns: child },
        childCardinality: "0..1",
      },
    ],
  };
}

/** 主キーではないカラム n への参照。n は、指定がなければ serial */
export function serialReference(n: Partial<Column> = {}, more: Partial<Table> = {}): Partial<Model> {
  const id = { name: "id", type: "int", notNull: true };
  const primaryKey = { columns: ["id"] };
  const columns = [id, { name: "n", type: "serial", ...n }, { name: "other", type: "bigint unsigned" }];
  return {
    tables: [
      { name: "p", columns, primaryKey, ...more },
      { name: "t", columns: [id, { name: "p_n", type: "bigint unsigned" }], primaryKey },
    ],
    relations: [
      {
        name: "fk",
        parent: { table: "p", columns: ["n"] },
        child: { table: "t", columns: ["p_n"] },
        childCardinality: "0..n",
      },
    ],
  };
}

export function reference(
  parent: string,
  child: string,
  relation: Partial<Model["relations"][number]> = {},
  more: Partial<Column> = {},
): Partial<Model> {
  return {
    tables: [
      { name: "p", columns: [column(parent)], primaryKey: { columns: ["c"] } },
      { name: "t", columns: [column(child, more)] },
    ],
    relations: [
      {
        name: "fk",
        parent: { table: "p", columns: ["c"] },
        child: { table: "t", columns: ["c"] },
        childCardinality: "0..n",
        ...relation,
      },
    ],
  };
}
