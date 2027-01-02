// 取り込めなかった定義の記録があるときの ddl と check。ほかのコマンドと、記録がないときは、何も変わらない。
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { run } from "../../src/cli/command.ts";
import { hasCommands } from "../../src/core/compare/safe-text.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type NotImportedItem, serializeNotImported } from "../../src/core/not-imported.ts";
import { withoutComments } from "../sql-comments.ts";

const shop = parseModel(readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8"));
const [first] = shop.tables;
const table = first?.name as string;

let dir: string;
const at = (name: string) => join(dir, name);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "not-imported-command-"));
  writeFileSync(at("shop.kasasagi.json"), serializeModel(shop));
});
afterEach(() => rmSync(dir, { recursive: true }));

async function command(name: string, ...more: string[]) {
  let [out, err] = ["", ""];
  const code = await run([name, at("shop.kasasagi.json"), ...more], {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}
const RECORD = "shop.kasasagi-not-imported.json";
const item = (name: string, more: Partial<NotImportedItem> = {}): NotImportedItem => ({
  ...{ id: `note:check:${name}`, code: "check", name, table, details: ["CHECK (n > 0)"] },
  ...more,
});
const record = (...notImported: NotImportedItem[]) =>
  writeFileSync(at(RECORD), serializeNotImported({ formatVersion: 1, database: shop.database, notImported }));
const OTHERS = [
  ["compare", "--with", "shop.kasasagi.json"],
  ["compare", "--with", "shop.kasasagi.json", "--format", "json"],
  ["show"],
  ["show", "--format", "json"],
  ["format", "--check"],
];
const others = () =>
  Promise.all(
    OTHERS.map(([name = "", ...args]) =>
      command(name, ...args.map((a) => (a.endsWith(".json") ? at(a) : a))),
    ),
  );

test("記録がなければ、出力は変わらない。compare、show、format は、記録があっても、壊れていても同じ", async () => {
  expect(await command("ddl")).toEqual({ code: 0, out: generateDdl(shop), err: "" });
  const checked = await command("check", "--format", "json");
  expect(JSON.parse(checked.out)).not.toHaveProperty("notImported");
  const before = await others();
  record(item("a"));
  expect(await others()).toEqual(before);
  writeFileSync(at(RECORD), "{");
  expect(await others()).toEqual(before);
});

describe("ddl", () => {
  test("先頭に一覧を足し、標準エラーでも知らせる。終了コードは 0", async () => {
    record(item("a"), item("b", { handled: true }), item("c", { table: "gone" }));
    const { code, out, err } = await command("ddl", "--lang", "ja");
    expect(code).toBe(0);
    expect(err).toBe("DDL に含まれない定義が 2 件あります。一覧は、DDL の先頭にあります\n");
    expect(out).toContain("-- NOT INCLUDED: 1 definition that kasasagi couldn't import.");
    expect(out).toContain("--   CHECK constraint ");
    expect(out).toContain("aren't in this model: gone");
    expect(withoutComments(out)).toBe(withoutComments(generateDdl(shop)));
    const written = await command("ddl", "--output", at("x.sql"), "--lang", "en");
    expect(written.err).toBe(
      "Wrote to x.sql\n2 definitions are not included in the DDL. They are listed at the top of it\n",
    );
    expect(readFileSync(at("x.sql"), "utf8")).toBe(out);
  });
  test("すべて対応済みなら、件数の 1 行だけ。空の記録では、何も足さない", async () => {
    record(item("b", { handled: true }));
    const found = await command("ddl");
    expect(found.err).toBe("");
    expect(found.out).toContain("-- 1 definition that kasasagi couldn't import is marked as handled.\n");
    record();
    expect(await command("ddl")).toEqual({ code: 0, out: generateDdl(shop), err: "" });
  });
  test.each([
    ["壊れている", '{"HIMITSU', "1 行目の 10 文字目"],
    ["形が違う", '{"formatVersion": 1, "HIMITSU": 1}', "決まった形になっていません"],
    ["新しい版", '{"formatVersion": 2, "HIMITSU": 1}', "新しい版"],
  ])("読めない記録では、何も出さずに 2 で終わる: %s", async (_, text, reason) => {
    writeFileSync(at(RECORD), text);
    for (const more of [[], ["--output", at("x.sql")]]) {
      const { code, out, err } = await command("ddl", ...more, "--lang", "ja");
      expect({ code, out }).toEqual({ code: 2, out: "" });
      expect(err).toContain(RECORD);
      expect(err).toContain(reason);
      expect(err).not.toContain("HIMITSU");
      expect(err).not.toContain(dir);
      expect(existsSync(at("x.sql"))).toBe(false);
    }
  });
  test("開けない記録でも、何も出さずに 2 で終わる", async () => {
    for (const occupy of [() => mkdirSync(at(RECORD)), () => symlinkSync("none", at(RECORD))]) {
      occupy();
      const { code, out, err } = await command("ddl", "--lang", "ja");
      expect({ code, out }).toEqual({ code: 2, out: "" });
      expect(err).toContain("確かめられません");
      expect(err).not.toContain(dir);
      rmSync(at(RECORD), { recursive: true });
    }
  });
  test("名前や説明の改行や制御文字で、コメントの外に出ない。端末への命令にもならない", async () => {
    const evil = "x\nDROP TABLE t;\r\u2028DROP TABLE u; */ \u001b[2J\n::error::y\u202e";
    record(
      item(evil, { details: [evil] }),
      item(`${evil}2`, { code: "routine", details: [] }),
      item(`${evil}3`, { table: evil }),
    );
    const { out, err } = await command("ddl");
    expect(out.split(/\r\n|[\n\r\u2028\u2029\u0085]/).filter((l) => l.includes("DROP"))).not.toEqual([]);
    for (const line of out.split(/\r\n|[\n\r\u2028\u2029\u0085]/))
      if (line.includes("DROP")) expect(line).toMatch(/^--/);
    expect(hasCommands(out) || hasCommands(err)).toBe(false);
    expect(withoutComments(out)).toBe(withoutComments(generateDdl(shop)));
  });
});

describe("check", () => {
  test("件数を知らせる。結果、注意、終了コードは変わらない", async () => {
    const before = [
      await command("check", "--lang", "ja"),
      await command("check", "--strict", "--format", "json"),
    ];
    record(item("a"), item("b", { handled: true }), item("c", { table: "gone" }));
    const text = await command("check", "--lang", "ja");
    expect(text).toEqual({
      ...before[0],
      out: `${before[0]?.out}取り込めなかった定義が 2 件あります(${RECORD})\n`,
    });
    const json = await command("check", "--strict", "--format", "json");
    expect(json).toMatchObject({ code: before[1]?.code, err: "" });
    expect(JSON.parse(json.out)).toEqual({
      ...JSON.parse(before[1]?.out as string),
      notImported: { file: RECORD, open: 2, handled: 1 },
    });
  });
  test("調べていないものは、取り込めなかった定義とは分けて数える", async () => {
    const details = [{ code: "noPrivilege" as const }];
    record(item("a"), item("trigger", { code: "notChecked", details }));
    const text = await command("check", "--lang", "ja");
    expect(text.out).toContain("取り込めなかった定義が 1 件あります");
    expect(text.out).toContain("調べていないものが 1 件あります。DB にあるかどうか分かりません");
    const json = await command("check", "--format", "json");
    expect(JSON.parse(json.out).notImported).toEqual({ file: RECORD, open: 1, handled: 0, unchecked: 1 });
    record(item("trigger", { code: "notChecked", details }));
    const { code, err } = await command("ddl", "--lang", "ja");
    expect(code).toBe(0);
    expect(err).toBe("調べていないものが 1 件あります。DB にあるかどうか分かりません\n");
  });
  test("読めない記録は、標準エラーで知らせるだけ", async () => {
    const before = await command("check", "--strict", "--format", "json");
    writeFileSync(at(RECORD), '{"HIMITSU');
    const found = await command("check", "--strict", "--format", "json");
    expect({ ...found, err: "" }).toEqual(before);
    expect(found.err).toContain(RECORD);
    expect(found.err).not.toContain("HIMITSU");
  });
});

test("リンクから開いても、先のファイルの隣の記録を使う", async () => {
  mkdirSync(at("real"));
  writeFileSync(at("real/x.kasasagi.json"), serializeModel(shop));
  rmSync(at("shop.kasasagi.json"));
  symlinkSync("real/x.kasasagi.json", at("shop.kasasagi.json"));
  writeFileSync(at(RECORD), "{");
  expect((await command("ddl")).err).toBe("");
  writeFileSync(at("real/x.kasasagi-not-imported.json"), "{");
  expect((await command("ddl")).err).toContain("x.kasasagi-not-imported.json");
});
