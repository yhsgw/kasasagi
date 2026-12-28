// 比べた結果の、画面での見せ方。
import { describe, expect, test } from "vitest";
import {
  compareWith,
  type Ignored,
  type Item,
  itemsIn,
  judge,
  type Other,
  type Report,
} from "../../src/core/compare/evaluate.ts";
import { countsOf, headline, listRows, type Mark, marksOf } from "../../src/core/compare/listing.ts";
import { type Pairing, renamesFrom } from "../../src/core/compare/renames.ts";
import { describeDifference, formatReport } from "../../src/core/compare/report.ts";
import { hasCommands } from "../../src/core/compare/safe-text.ts";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { type Column, emptyModel, type Model, type Table, type View } from "../../src/core/model.ts";
import { TEXTS } from "../../src/i18n/languages.ts";
import { translator } from "../../src/i18n/message.ts";
import { JAPANESE } from "../japanese.ts";

const ja = translator("ja");
const headlineOf = (found: Report) => {
  const text = headline(found);
  return text === undefined ? undefined : ja.say(text);
};
const written = ({ text, short }: Mark) => ({ text: ja.say(text), short: ja.say(short) });

const table = (name: string, ...columns: (string | Column)[]): Table => ({
  name,
  columns: columns.map((c) => (typeof c === "string" ? { name: c, type: "integer" } : c)),
});
const model = (tables: Table[], views: View[] = []): Model => ({ ...emptyModel("x"), tables, views });
const view = (name: string, sql: string): View => ({ name, sql: [sql], columns: [] });

interface Extra {
  kind?: Other["theirs"]["kind"];
  skipped?: Skipped[];
  partial?: true;
  pairings?: Pairing[];
  ignore?: Ignored[];
  reviewed?: (i: Item) => boolean;
  recorded?: string[];
}
function report(mine: Model, theirs: Model, extra: Extra = {}): Report {
  const other: Other = {
    model: theirs,
    skipped: extra.skipped ?? [],
    ...(extra.partial ? { partial: true } : {}),
    theirs: { kind: extra.kind ?? "database", database: "postgresql" },
  };
  const renames = renamesFrom(extra.pairings ?? [], mine, theirs);
  const found = compareWith(mine, other, renames);
  const matched = itemsIn(found)
    .filter((i) => extra.reviewed?.(i))
    .map((i) => i.id);
  return judge({
    ...{ mine, file: "x.kasasagi.json", other, renames, found },
    recorded: new Set([...matched, ...(extra.recorded ?? [])]),
    matched: new Set(matched),
    reviewedFile: "x.kasasagi-reviewed.json",
    ignore: extra.ignore ?? [],
  });
}
const check: Skipped = { code: "check", name: "a.c", detail: "id > 0" };
const same = model([table("a", "id")]);

describe("違いがないときの文", () => {
  test("何も残っていないときだけ、「違いはありません」と書く", () => {
    expect(headlineOf(report(same, same))).toBe("違いはありません。");
    expect(headlineOf(report(same, same, { kind: "opened" }))).toBe("変えたところはありません。");
  });
  const named = model([{ ...table("a", "id"), logicalName: "A" }]);
  test.each<[string, Report, RegExp]>([
    ["図にできない定義", report(same, same, { skipped: [check] }), /比べていないものが 1 件/],
    ["権限の不足", report(same, same, { partial: true }), /見えていないものがあるかもしれません/],
    ["確認済み", report(same, same, { skipped: [check], reviewed: () => true }), /確認済みのものが 1 件/],
    ["表示しない違い", report(named, same, { ignore: ["description"] }), /表示していない違いが 1 件/],
    [
      "要確認",
      report(model([], [view("v", "select 1")]), model([], [view("v", "select 2 + f(1)")])),
      /要確認が 1 件/,
    ],
    ["見えないテーブル", report(same, model([]), { partial: true }), /比べられないものが 1 件/],
  ])("%s があれば、書かない", (_title, found, expected) => {
    expect(headlineOf(found)).toMatch(expected);
    expect(headlineOf(found)).not.toMatch(/^違いはありません/);
  });
  test("確かな違いがあれば、文は出さない", () => {
    expect(headlineOf(report(same, model([])))).toBeUndefined();
  });
});

test("テーブルごとにまとめ、件数を付ける。確認済みは、見るときだけ入れる", () => {
  const mine = model([table("b", "id", "x"), table("a", "id", "tel"), table("only", "id")]);
  const theirs = model([table("a", "id", "phone"), table("b", "id")]);
  const found = report(mine, theirs, {
    skipped: [check],
    reviewed: (i) => i.id === "column:b.x",
    recorded: ["table:gone"],
  });
  const brief = (withReviewed: boolean) =>
    listRows(found, withReviewed).map((r) => (r.type === "head" ? `# ${ja.say(r.title)} ${r.count}` : r.key));
  const [candidate] = found.renameCandidates;
  expect(candidate).toMatchObject({ table: "a", mine: "tel", theirs: "phone" });
  expect(brief(false)).toEqual([
    "# a 3",
    '["rename","column","a","tel","phone"]',
    "column:a.phone",
    "column:a.tel",
    "# only 1",
    "table:only",
    "# 比べていないもの(図にできない定義) 1",
    "note:check:a.c",
  ]);
  expect(brief(true)).toEqual(expect.arrayContaining(["# b 1", "column:b.x", "unused:table:gone"]));
  expect(countsOf(found)).toEqual({ sure: 3, candidates: 1, review: 0, unreadable: 0, notCompared: 1 });
});

test("図の印は文字で示す。見えないだけのものを「モデルだけ」と書かない", () => {
  const mine = model([table("a", "id", "x"), table("only", "id")], [view("v", "select 1")]);
  const theirs = model([table("a", "id"), table("came", "id")], [view("v", "select 1 + f(2)")]);
  const marks = (extra: Extra = {}) =>
    new Map([...marksOf(report(mine, theirs, extra), mine)].map(([name, mark]) => [name, written(mark)]));
  expect([...marks()]).toEqual([
    ["only", { text: "モデルだけ", short: "片方" }],
    ["a", { text: "違い 1", short: "違い 1" }],
    ["v", { text: "要確認 1", short: "確認 1" }],
  ]);
  expect(marks({ partial: true }).get("only")?.text).toBe("比べられない");
  expect(marks({ kind: "opened" }).get("only")?.text).toBe("追加");
});

test("開いている間の変更は、追加、削除、前と今で書く", () => {
  const mine = model([table("a", "id", { name: "x", type: "text" }), table("new", "id")]);
  const theirs = model([table("a", "id", "x"), table("old", "id")]);
  const found = report(mine, theirs, { kind: "saved" });
  const text = found.differences.map((d) => {
    const { place, what, body } = describeDifference(d, found);
    return `${place} ${ja.say(what)}: ${ja.say(body)}`;
  });
  expect(text).toEqual([
    "old テーブル: 削除しました 1 カラム",
    "new テーブル: 追加しました 1 カラム",
    "a.x 型: 前 integer、今 text",
  ]);
  // 改名は記録から分かるので、候補は出さない
  expect(found.renameCandidates).toEqual([]);
  expect(formatReport(found, "markdown", "ja")).toContain("最後に保存したときの内容 を比べました");
});

describe("利用者が決めた改名", () => {
  const mine = model([table("a", "id", "tel"), table("b", "id")], [view("v", "select 1")]);
  const theirs = model([table("a2", "id", "phone"), table("b", "id")], [view("w", "select 1")]);
  const pairings: Pairing[] = [
    { object: "table", mine: "a", theirs: "a2" },
    { object: "column", table: "a", mine: "tel", theirs: "phone" },
    { object: "view", mine: "v", theirs: "w" },
  ];
  test("改名として比べ、使っているところを違いにしない", () => {
    const found = report(mine, theirs, { pairings });
    expect(found.differences.map((d) => `${d.op} ${d.id}`)).toEqual([
      "rename table:a:name",
      "rename column:a.tel:name",
      "rename view:v:name",
    ]);
  });
  // どちらが新しいかは分からないので、変えた向きを書かない
  test.each<[Other["theirs"]["kind"], string, string]>([
    ["database", "モデル", "DB"],
    ["file", "モデル", "DB"],
    ["model", "モデル", "相手"],
    ["disk", "こちら", "ファイル"],
  ])("%s との比較では、両方の名前を並べるだけにする", (kind, side, at) => {
    const found = report(mine, theirs, { pairings, kind });
    const text = found.differences.map((d) => ja.say(describeDifference(d, found).body));
    expect(text).toEqual([
      `名前が違います: ${side} a、${at} a2`,
      `名前が違います: ${side} tel、${at} phone`,
      `名前が違います: ${side} v、${at} w`,
    ]);
    for (const format of ["text", "markdown"] as const)
      expect(formatReport(found, format, "ja")).not.toMatch(/から .* に変/);
  });
  test("編集や読み直しで合わなくなった組は、使わない", () => {
    const size = (m: Model, t: Model, p = pairings) => {
      const { tables, columns } = renamesFrom(p, m, t);
      return [tables.size, columns.size];
    };
    expect(size(mine, theirs)).toEqual([2, 1]);
    // 相手の名前にそろえた
    expect(size(theirs, theirs)).toEqual([0, 0]);
    // 相手にも、古い名前がある
    expect(size(mine, model([...theirs.tables, table("a", "id")], theirs.views))).toEqual([1, 0]);
    // 同じ名前を 2 回使う
    expect(size(mine, theirs, [...pairings, { object: "table", mine: "a", theirs: "a2" }])).toEqual([2, 1]);
    expect(size(mine, model([]))).toEqual([0, 0]);
  });
});

test("1000 件を超える違いでも、並べるのに時間がかからない", () => {
  const many = (extra: string[]) =>
    model(Array.from({ length: 1000 }, (_, i) => table(`t${i}`, "id", ...extra.map((c) => `${c}${i}`))));
  const found = report(many(Array.from({ length: 15 }, (_, i) => `c${i}_`)), many([]));
  const started = performance.now();
  const rows = listRows(found, false);
  expect(rows).toHaveLength(16_000);
  expect(performance.now() - started).toBeLessThan(1000);
});

test("主キーの名前の違いは、テーブルの名前の違いと読み違えない文にする。JSON の形は変えない", () => {
  const keyed = (name?: string): Model => ({
    ...emptyModel("x", "postgresql"),
    tables: [
      {
        name: "authors",
        columns: [{ name: "id", type: "integer", notNull: true }],
        primaryKey: { ...(name === undefined ? {} : { name }), columns: ["id"] },
      },
    ],
  });
  const found = report(keyed(), keyed("old_pkey"), { kind: "database" });
  expect(formatReport(found, "text", "ja")).toContain("authors 主キーの名前: モデル なし、DB old_pkey");
  expect(JSON.parse(formatReport(found, "json", "ja")).differences).toMatchObject([
    { id: "primaryKey:authors:name", object: "primaryKey", table: "authors", name: "", field: "name" },
  ]);
});

describe("日本語と英語の両方で", () => {
  const LANGUAGES = ["ja", "en"] as const;
  /** 端末や CI への命令、改行、見えない文字、markdown の記法、訳の値の場所に見えるもの */
  const EVIL =
    "\u001b[31m::error::x\r\n::set-output name=a::b\n##[error]y ##vso[task.x]z\u202e\u0085\u2028 `` ` [l](http://x) <img src=x> @all | {mine} {count}";
  /** どの種類の文も出るように、違いと記録を作る。n は、値として入れる文字 */
  const everything = (n: string, extra: Extra = {}): Report => {
    const mine: Model = {
      ...model(
        [
          { ...table(`a${n}`, "id", { name: `x${n}`, type: `t${n}`, default: `1${n}` }), logicalName: n },
          { ...table("k", "id"), primaryKey: { name: `p${n}`, columns: ["id"] } },
          table(`only${n}`, "id"),
        ],
        [view(`v${n}`, "select 1"), view("w", `select ${n}`)],
      ),
      schema: `s${n}`,
    };
    const theirs = model(
      [
        table(`a${n}`, "id", { name: `x${n}`, type: `u${n}` }, `came${n}`),
        { ...table("k", "id"), primaryKey: { columns: ["id"] } },
        table(`other${n}`, "id"),
      ],
      [view(`v${n}`, "select 1 + f(2)"), view("w", `select 2 ${n}`)],
    );
    const pairings: Pairing[] = [{ object: "table", mine: `only${n}`, theirs: `other${n}` }];
    const skipped: Skipped[] = [
      { code: "check", name: `a.c${n}`, detail: n === "" ? "id > 0" : n },
      { code: "trigger", name: `a.t${n}`, detail: "" },
    ];
    const found = report(mine, theirs, { skipped, recorded: [`table:gone${n}`], pairings, ...extra });
    return {
      ...found,
      mine: { file: `f${n}` },
      theirs: { ...found.theirs, file: n, schema: `s${n}` },
      moved: 2,
    };
  };
  const KINDS = ["database", "file", "model", "opened", "saved", "disk"] as const;
  const variants = (n: string) =>
    KINDS.flatMap((kind) => [
      everything(n, { kind }),
      everything(n, { kind, partial: true, pairings: [], ignore: ["description"] }),
      everything(n, { kind, pairings: [], reviewed: (i) => i.id.startsWith("note:") }),
    ]);
  /** markdown のコードの中身と、その外 */
  const CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
  const codesIn = (text: string) => [...text.matchAll(CODE)].map((m) => m[2]).sort();

  test("値の中の改行、制御文字、命令、markdown は、訳した後も働かない", () => {
    const [plain, evil] = [variants(""), variants(EVIL)];
    evil.forEach((found, i) => {
      const codes = LANGUAGES.map((language) => {
        for (const format of ["text", "markdown", "json"] as const)
          expect(hasCommands(formatReport(found, format, language))).toBe(false);
        const text = formatReport(found, "text", language);
        // 値の改行で、行が増えない
        const lines = (r: Report | undefined) =>
          r &&
          formatReport(r, "text", language)
            .split("\n")
            .filter((l) => !l.includes("--rename")).length;
        expect(lines(found)).toBe(lines(plain[i]));
        // 訳の値の場所と同じ書き方の値を、置き換えない
        expect(text).toContain("{mine} {count}");
        const markdown = formatReport(found, "markdown", language);
        // 値はコードの中だけにあり、外には記法が残らない
        expect(markdown.replace(CODE, "")).not.toMatch(/[`<>[\]@|{}]|http|error/);
        return codesIn(markdown);
      });
      // 数で変わる文(「3 カラム」など)のほかは、どちらの言語でも同じ値が出る
      const values = codes.map((c) => c.filter((x) => x?.includes("{mine}")));
      expect(values[0]?.length).toBeGreaterThan(5);
      expect(values[1]).toEqual(values[0]);
    });
  });

  test("値を除けば、英語の結果に日本語が残らない。JSON は言語で変わらない", () => {
    for (const found of variants("").map((r): Report => ({ ...r, notCompared: [], information: [] }))) {
      for (const format of ["text", "markdown"] as const) {
        expect(formatReport(found, format, "ja")).toMatch(JAPANESE);
        expect(formatReport(found, format, "en")).not.toMatch(JAPANESE);
      }
      expect(formatReport(found, "json", "en")).toBe(formatReport(found, "json", "ja"));
    }
  });

  test("結果に出す訳の文に、markdown と CI の記法を書けない", () => {
    const wrong = LANGUAGES.flatMap((language) =>
      Object.entries(TEXTS[language])
        .filter(([key]) => /^(report|difference|object|field|value|target|rename|scope|partial)\./.test(key))
        .flatMap(([key, entry]) =>
          (typeof entry === "string" ? [entry] : Object.values(entry)).map((text) => ({
            language,
            key,
            text,
          })),
        )
        .filter(({ text }) => /[`<>[\]@|*_#\\]|::|https?:/.test(text)),
    );
    expect(wrong).toEqual([]);
  });
});
