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
import { countsOf, headline, listRows, marksOf } from "../../src/core/compare/listing.ts";
import { type Pairing, renamesFrom } from "../../src/core/compare/renames.ts";
import { describeDifference, formatReport } from "../../src/core/compare/report.ts";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { type Column, emptyModel, type Model, type Table, type View } from "../../src/core/model.ts";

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
const check: Skipped = { kind: "CHECK 制約", name: "a.c", detail: "id > 0" };
const same = model([table("a", "id")]);

describe("違いがないときの文", () => {
  test("何も残っていないときだけ、「違いはありません」と書く", () => {
    expect(headline(report(same, same))).toBe("違いはありません。");
    expect(headline(report(same, same, { kind: "opened" }))).toBe("変えたところはありません。");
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
    expect(headline(found)).toMatch(expected);
    expect(headline(found)).not.toMatch(/^違いはありません/);
  });
  test("確かな違いがあれば、文は出さない", () => {
    expect(headline(report(same, model([])))).toBeUndefined();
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
    listRows(found, withReviewed).map((r) => (r.type === "head" ? `# ${r.title} ${r.count}` : r.key));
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
  expect([...marksOf(report(mine, theirs), mine)]).toEqual([
    ["only", { text: "モデルだけ", short: "片方" }],
    ["a", { text: "違い 1", short: "違い 1" }],
    ["v", { text: "要確認 1", short: "確認 1" }],
  ]);
  expect(marksOf(report(mine, theirs, { partial: true }), mine).get("only")?.text).toBe("比べられない");
  expect(marksOf(report(mine, theirs, { kind: "opened" }), mine).get("only")?.text).toBe("追加");
});

test("開いている間の変更は、追加、削除、前と今で書く", () => {
  const mine = model([table("a", "id", { name: "x", type: "text" }), table("new", "id")]);
  const theirs = model([table("a", "id", "x"), table("old", "id")]);
  const found = report(mine, theirs, { kind: "saved" });
  const text = found.differences.map((d) => {
    const { place, what, body } = describeDifference(d, found);
    return `${place} ${what}: ${body.map((p) => (typeof p === "string" ? p : p.code)).join("")}`;
  });
  expect(text).toEqual([
    "old テーブル: 削除しました 1 カラム",
    "new テーブル: 追加しました 1 カラム",
    "a.x 型: 前 integer、今 text",
  ]);
  // 改名は記録から分かるので、候補は出さない
  expect(found.renameCandidates).toEqual([]);
  expect(formatReport(found, "markdown")).toContain("最後に保存したときの内容 を比べました");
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
    const text = found.differences.map((d) =>
      describeDifference(d, found)
        .body.map((p) => (typeof p === "string" ? p : p.code))
        .join(""),
    );
    expect(text).toEqual([
      `名前が違います: ${side} a、${at} a2`,
      `名前が違います: ${side} tel、${at} phone`,
      `名前が違います: ${side} v、${at} w`,
    ]);
    for (const format of ["text", "markdown"] as const)
      expect(formatReport(found, format)).not.toMatch(/から .* に変/);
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
  expect(formatReport(found, "text")).toContain("authors 主キーの名前: モデル なし、DB old_pkey");
  expect(JSON.parse(formatReport(found, "json")).differences).toMatchObject([
    { id: "primaryKey:authors:name", object: "primaryKey", table: "authors", name: "", field: "name" },
  ]);
});
