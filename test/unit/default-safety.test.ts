// カラムのデフォルトの式に、別の文や、psql などの命令を仕込んだモデルから、危ない DDL を作らないこと。
import { expect, test } from "vitest";
import { dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { DATABASES, type Database, emptyModel, type Model } from "../../src/core/model.ts";
import { expressionProblem } from "../../src/core/sql/query.ts";
import { translator } from "../../src/i18n/message.ts";
import { JAPANESE } from "../japanese.ts";
import { checkDesign } from "../texts.ts";

const model = (database: Database, value: string): Model => ({
  ...emptyModel("x", database),
  tables: [
    {
      name: "t",
      columns: [
        { name: "a", type: database === "bigquery" ? "INT64" : "integer", default: value },
        { name: "b", type: database === "bigquery" ? "STRING" : "varchar(10)", default: "'残る'" },
      ],
    },
  ],
});

const UNSAFE: [string, string, RegExp][] = [
  ["シェルの命令", "0 \\! echo x", /引用符の外に \\ は書けません/],
  ["改行のあとの命令", "0\n\\! echo x", /引用符の外に \\ は書けません/],
  ["別の文", "0); drop table t; create table u (a int", /; は書けません。書けるのは、1 つの式だけです/],
  ["閉じない引用符", "'a", /引用符が閉じていません/],
  ["閉じないコメント", "0 /* a", /コメントが閉じていません/],
  ["行のコメント", "0 -- a", /行のコメントで終わる式は書けません/],
  ["合わない括弧", "0), b int default (1", /括弧の数が合いません/],
  ["制御文字", "0 \u0000", /使えない制御文字があります/],
  ["空", " ", /式がありません/],
];

test.each(DATABASES)("%s では、危ないデフォルトを DDL に書かず、理由を示す", (database) => {
  for (const [what, value, reason] of UNSAFE) {
    const m = model(database, value);
    const ddl = generateDdl(m);
    expect(ddl, what).toMatch(/^-- The default of t\.a is not included/);
    // DDL のコメントは、いつも英語
    const comment = ddl.split("\n")[0];
    const problem = expressionProblem(value, dialectOf(m).views.syntax);
    expect(comment, what).toContain(`(${translator("en").say(problem?.text ?? "")})`);
    expect(comment, what).not.toMatch(JAPANESE);
    // 書かないほかは、デフォルトのないモデルと同じ
    const [table] = m.tables;
    const [a, b] = table?.columns ?? [];
    const without = { ...m, tables: [{ ...table, columns: [{ ...a, default: undefined }, b] }] } as Model;
    expect(ddl.slice(ddl.indexOf("\n") + 1), what).toBe(dialectOf(m).generateDdl(without));
    expect(checkDesign(m), what).toContainEqual({
      severity: "error",
      table: "t",
      message: expect.stringMatching(reason),
    });
  }
});

test.each(["mysql", "mariadb"] as const)("%s では、実行されるコメントも書かない", (database) => {
  for (const value of ["0 /*! + 1 */", ...(database === "mariadb" ? ["0 /*M! + 1 */"] : [])]) {
    expect(generateDdl(model(database, value))).toContain("Executable comments");
  }
});

test.each(DATABASES)("%s では、文字列の中の記号やコメントは、そのまま書ける", (database) => {
  const backslash = dialectOf({ database }).views.syntax.backslash === "always" ? "\\\\" : "\\";
  for (const value of ["'a;b'", `'${backslash}! echo'`, "(1 + 2)", "(1 /* ; */ + 2)", "'--'"]) {
    const m = model(database, value);
    expect(generateDdl(m), value).toBe(dialectOf(m).generateDdl(m));
    expect(generateDdl(m), value).toContain(value);
  }
});
