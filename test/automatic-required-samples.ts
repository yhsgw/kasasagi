// 「必須」と書かなくても DB が NOT NULL にする、番号のカラムの設計。どれも、番号のカラム no は主キーだけにはしない。
import { type Column, type Database, emptyModel, type Model, type Table } from "../src/core/model.ts";

export const NUMBERED_SOURCES = ["postgresql", "mysql", "mariadb"] as const;
type Source = (typeof NUMBERED_SOURCES)[number];

const IDENTITIES: Record<Source, readonly NonNullable<Column["identity"]>[]> = {
  postgresql: ["always", "byDefault"],
  mysql: ["byDefault"],
  mariadb: ["byDefault"],
};
const MYSQL_INTEGERS = ["tinyint", "smallint", "mediumint", "int", "bigint"];
const INTEGERS: Record<Source, readonly string[]> = {
  postgresql: ["smallint", "integer", "bigint"],
  mysql: [...MYSQL_INTEGERS, "tinyint(1)", "bigint unsigned"],
  mariadb: [...MYSQL_INTEGERS, "tinyint(1)", "bigint unsigned"],
};
const SERIALS: Record<Source, readonly string[]> = {
  postgresql: ["smallserial", "serial", "bigserial", "SERIAL8"],
  mysql: ["serial", "SERIAL"],
  mariadb: ["serial", "SERIAL"],
};

/** 番号のカラム no と、必須ではないただのカラム memo を持つテーブル t */
export function withNumber(
  database: Database,
  no: Omit<Column, "name">,
  more: Partial<Table> = {},
  domains: Model["domains"] = [],
): Model {
  const table: Table = {
    name: "t",
    columns: [
      { name: "id", type: "bigint", notNull: true },
      { name: "no", ...no },
      { name: "memo", type: "integer" },
    ],
    primaryKey: { columns: ["id"] },
    // MySQL と MariaDB の自動採番には、先頭のカラムになるキーが要る
    indexes: [{ name: "t_no", columns: [{ name: "no" }] }],
    ...more,
  };
  return { ...emptyModel("x", database), domains, tables: [table] };
}

/** その DB で、no に「必須」と書いていない設計 */
export const numberedSamples = (database: Source): [title: string, model: Model][] => {
  const kinds: [title: string, type: string, column: Pick<Column, "identity">][] = [
    ...SERIALS[database].map((type): [string, string, object] => [type, type, {}]),
    ...IDENTITIES[database].flatMap((identity) =>
      INTEGERS[database].map((type): [string, string, Pick<Column, "identity">] => [
        `${type} の自動採番(${identity})`,
        type,
        { identity },
      ]),
    ),
  ];
  return kinds.flatMap(([title, type, column]): [string, Model][] => [
    [title, withNumber(database, { type, ...column })],
    [
      `型ドメインで ${title}`,
      withNumber(database, { domain: "番号", ...column }, {}, [{ name: "番号", type }]),
    ],
    [`主キーがなく、${title}`, withNumber(database, { type, ...column }, { primaryKey: undefined })],
    [
      `組の主キーの中の ${title}`,
      withNumber(database, { type, ...column }, { primaryKey: { columns: ["no", "id"] } }),
    ],
  ]);
};
