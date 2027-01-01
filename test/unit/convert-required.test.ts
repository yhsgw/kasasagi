// serial と自動採番のカラムは、「必須」と書かなくても DB が NOT NULL にする。
// SQLite の下書きでは、主キーでないと自動採番が落ちるので、「必須」を書いて残す。
import { describe, expect, test } from "vitest";
import { serializeModel } from "../../src/core/file.ts";
import { type Column, DATABASES, type Model } from "../../src/core/model.ts";
import { NUMBERED_SOURCES, numberedSamples, withNumber } from "../automatic-required-samples.ts";
import { checkDesign, convertModel } from "../texts.ts";

const DROPPED = {
  status: "dropped",
  target: "t.no",
  message: "自動採番。SQLite では、1 つのカラムだけの主キーにしか付けられません",
};
const column = (m: Model, name: string) => m.tables[0]?.columns.find((c) => c.name === name);
/** no に「必須」と書いた、同じ設計 */
const marked = (m: Model): Model => ({
  ...m,
  tables: m.tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => (c.name === "no" ? { ...c, notNull: true } : c)),
  })),
});

describe.each(NUMBERED_SOURCES)("%s → sqlite", (from) => {
  test.each(numberedSamples(from))("主キーではない番号のカラムの「必須」を残す: %s", (_title, source) => {
    const before = serializeModel(source);
    const { model, notes } = convertModel(source, "sqlite");
    expect([column(model, "no")?.notNull, column(model, "no")?.identity]).toEqual([true, undefined]);
    expect(column(model, "memo")?.notNull).toBeUndefined();
    expect(notes).toContainEqual(DROPPED);
    expect(checkDesign(model).filter((i) => i.severity === "error")).toEqual([]);
    // 「必須」と書いてあるときと、下書きも知らせも同じ。元の設計は変えない
    expect({ model, notes }).toEqual(convertModel(marked(source), "sqlite"));
    expect(serializeModel(source)).toBe(before);
  });

  test("番号のカラムがなければ、「必須」を足さない", () => {
    const { model } = convertModel(withNumber(from, { type: "integer" }), "sqlite");
    expect(model.tables[0]?.columns.map((c) => c.notNull)).toEqual([true, undefined, undefined]);
  });
});

test("BigQuery の自動採番には、「必須」を足さない", () => {
  // 公式の文書では、NULL が入らないとは言い切れない
  for (const identity of ["always", "byDefault"] as const) {
    const source = withNumber("bigquery", { type: "INT64", identity }, { indexes: undefined });
    const { model, notes } = convertModel(source, "sqlite");
    expect([column(model, "no")?.notNull, column(model, "no")?.identity]).toEqual([undefined, undefined]);
    expect(notes).toContainEqual(DROPPED);
  }
});

test("SQLite の 1 つのカラムだけの主キーでは、自動採番のまま残る", () => {
  const no: Omit<Column, "name"> = { type: "integer", identity: "byDefault" };
  const source = withNumber("postgresql", no, { primaryKey: { columns: ["no"] } });
  const { model, notes } = convertModel(source, "sqlite");
  expect(column(model, "no")).toEqual({ name: "no", type: "integer", notNull: true, identity: "byDefault" });
  expect(notes).not.toContainEqual(DROPPED);
});

test("SQLite のほかへの変換では、番号のカラムの「必須」を変えない", () => {
  for (const from of NUMBERED_SOURCES)
    for (const to of DATABASES.filter((d) => d !== from && d !== "sqlite"))
      for (const [title, source] of numberedSamples(from)) {
        const no = column(convertModel(source, to).model, "no");
        // MySQL と MariaDB の間の serial は、型がそのまま残り、付けた先の DB が必須にする
        const kept = no?.identity === undefined;
        expect(no?.notNull, `${from} → ${to}: ${title}`).toBe(kept ? undefined : true);
        if (kept) expect(no?.type ?? no?.domain, `${from} → ${to}: ${title}`).toMatch(/^(serial|番号)$/i);
      }
});
