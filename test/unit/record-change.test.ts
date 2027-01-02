// 取り込んだ分を、保存するまで画面で覚えておくところ。元に戻す、やり直す、改名、控えから戻す。
import { beforeEach, describe, expect, test } from "vitest";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { follow, followAs, renamesBetween, startLineage } from "../../src/core/compare/lineage.ts";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { renameTable } from "../../src/core/edit.ts";
import type { Model } from "../../src/core/model.ts";
import {
  applyChange,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
} from "../../src/core/not-imported.ts";
import { fitTo } from "../../src/core/not-imported-fit.ts";
import { changeFor, keepRecord, restoreRecord } from "../../src/web/record-change.ts";
import { brief, check, modelOf, recordOf, Session } from "../record-session.ts";

const [A, B, C] = [check("a", "x"), check("b", "y"), check("a", "z")];
/** テーブルに付かないもの */
const ROUTINE: Skipped = { code: "routine", name: "f", detail: "" };
const trigger = (table: string, name: string): Skipped => ({
  ...{ code: "trigger", name: `${table}.${name}`, detail: "", table },
});
const markAll = (file: NotImported) => {
  for (const item of file.notImported) item.handled = true;
  return file;
};

describe("取り込み", () => {
  test("保存したときに書く。元に戻せば、書かない", () => {
    const s = new Session(modelOf("a")).import(modelOf("a", "b"), A, B);
    expect(s.change?.set?.items).toHaveLength(2);
    s.undo();
    expect(s.change).toBeUndefined();
    expect(s.save().file).toBeUndefined();
  });
  test("保存したあとで元に戻して保存すると、取り込む前の一覧に戻る。印も戻る", () => {
    const start = modelOf("a");
    const before = recordOf(start, C);
    for (const item of before.notImported) item.handled = true;
    const s = new Session(start, before).import(modelOf("a", "b"), A, B).save();
    expect(s.items).toEqual(["a.x@a", "b.y@b"]);
    expect(s.undo().save().items).toEqual(["a.z@a+"]);
  });
  test("記録がなかったなら、空の一覧になる", () => {
    const s = new Session(modelOf("a")).import(modelOf("a"), A).save().undo().save();
    expect(s.items).toEqual([]);
  });
  test("取り込んだあとの編集と改名に付いていく", () => {
    const s = new Session(modelOf("a")).import(modelOf("a", "b"), A, B);
    s.rename("a", "t").rename("b", "a");
    expect(s.save().items).toEqual(["a.x@t", "b.y@a"]);
    expect(s.rename("t", "u").save().items).toEqual(["a.x@u", "b.y@a"]);
  });
  test("改名してから取り込んで、両方を元に戻しても、前の一覧のまま", () => {
    const s = new Session(modelOf("a"), recordOf(modelOf("a"), A));
    s.rename("a", "t").import(modelOf("a", "b"), B).save();
    expect(s.items).toEqual(["b.y@b"]);
    expect(s.undo().save().items).toEqual(["a.x@t"]);
    expect(s.undo().save().items).toEqual(["a.x@a"]);
  });
  test("続けて 2 回取り込んで、1 つずつ戻す", () => {
    const s = new Session(modelOf("a")).import(modelOf("a"), A).import(modelOf("a", "b"), B);
    expect(brief(s.change?.set?.items)).toEqual(["b.y@b"]);
    expect(s.undo().save().items).toEqual(["a.x@a"]);
    expect(s.undo().save().items).toEqual([]);
  });
  test("取り込みを保存したあとで付けた印は、次に取り込んで戻しても残る", () => {
    const s = new Session(modelOf("a")).import(modelOf("a"), A).save();
    for (const item of s.file?.notImported ?? []) item.handled = true;
    s.import(modelOf("a"), C).save();
    expect(s.items).toEqual(["a.z@a"]);
    expect(s.undo().save().items).toEqual(["a.x@a+"]);
  });
  test("付けた印と作った記録は、元に戻すとやり直すをはさんでも残る", () => {
    const s = new Session(modelOf("a", "b")).import(modelOf("a", "b"), A).save();
    const [item] = (s.file as NotImported).notImported as [NotImportedItem];
    const imported = s.write({ ...item, handled: true }).present;
    expect(s.undo().save().items).toEqual([]);
    expect(s.redo(imported).save().items).toEqual(["a.x@a+"]);
    expect(s.undo().save().items).toEqual([]);
    // 比べて、記録を作る。印は、あとから作ったもののとおり
    s.write(...itemsFrom(s.saved, [A, B]));
    expect(s.redo(imported).save().items).toEqual(["a.x@a", "b.y@b"]);
    expect(s.undo().save().items).toEqual(["a.x@a", "b.y@b"]);
  });
  test("取り込みのあとで足されたものは、画面からでも、ほかでも、元に戻しても残る", () => {
    const later = {
      ...(itemsFrom(modelOf("t"), [check("t", "later")])[0] as NotImportedItem),
      handled: true,
    };
    const start = () =>
      new Session(modelOf("a"), recordOf(modelOf("a"), A)).import(modelOf("a"), C).rename("a", "t").save();
    const all = (s: Session) => [...(s.file?.notImported ?? []), later as NotImportedItem];
    const ours = start();
    ours.write(...all(ours));
    const others = start();
    others.file = { formatVersion: 1, database: "postgresql", notImported: all(others) };
    // 次の取り込みのときに、画面が初めて知る
    const known = start();
    known.file = { formatVersion: 1, database: "postgresql", notImported: all(known) };
    known.import(modelOf("t"), check("t", "k")).save().undo();
    for (const s of [ours, others, known]) {
      expect(s.undo().undo().save().items).toEqual(["a.x@a", "t.later@a+"]);
    }
  });
  test("保存していない取り込みがある間に、ほかで足されたものも、元に戻したときに残る", () => {
    const later = check("a", "later");
    const s = new Session(modelOf("a"), recordOf(modelOf("a"), A)).import(modelOf("a"), C);
    s.file = recordOf(modelOf("a"), A, later);
    s.import(modelOf("a"), C, later).save();
    expect(s.items).toEqual(["a.later@a", "a.z@a"]);
    expect(s.undo().save().items).toEqual(["a.later@a", "a.z@a"]);
    expect(s.undo().save().items).toEqual(["a.later@a", "a.x@a"]);
  });
  test("記録がなくなっている間に取り込んでも、覚えている一覧は捨てない", () => {
    const s = new Session(modelOf("a")).import(modelOf("a"), A).save();
    s.file = undefined;
    expect(s.import(modelOf("a"), C).save().undo().save().items).toEqual(["a.x@a"]);
  });
  test("記録がなくなっていれば、同じ内容の取り込みでも書き直す", () => {
    const s = new Session(modelOf("a")).import(modelOf("a"), A).save();
    s.file = undefined;
    expect(s.import(modelOf("a"), A).save().items).toEqual(["a.x@a"]);
  });
  test("記録を読めないまま取り込んだあと、直してから元に戻しても、直した記録に触らない", () => {
    for (const skipped of [[C], []]) {
      const s = new Session(modelOf("a"), recordOf(modelOf("a"), A));
      s.isBroken = true;
      s.import(modelOf("a"), ...skipped);
      // 記録を変えようとしたことを、保存したときに知らせる
      expect(s.change?.set).toBeDefined();
      s.save().isBroken = false;
      expect(s.undo().save().items).toEqual(["a.x@a"]);
    }
  });
  test("同じ一覧なら、変えるものはない", () => {
    const s = new Session(modelOf("a"), recordOf(modelOf("a"), A)).import(modelOf("a"), A);
    expect(s.change).toBeUndefined();
  });
  test("ほかで足されたものは、消さない", () => {
    const s = new Session(modelOf("a"), recordOf(modelOf("a"), A)).import(modelOf("a"), C);
    s.file = recordOf(modelOf("a", "b"), A, B);
    expect(s.save().items).toEqual(["a.z@a", "b.y@b"]);
  });
  test("改名だけなら、改名だけを渡す", () => {
    const s = new Session(modelOf("a")).rename("a", "b");
    expect(s.change).toEqual({ renamed: [["a", "b"]] });
  });
});

describe("見えていないものがあるかもしれない取り込み", () => {
  test("今の図にあるテーブルの分は、見えなくても残す。見えた分は新しくする", () => {
    const file = markAll(recordOf(modelOf("a", "b"), A, B, trigger("a", "t")));
    const s = new Session(modelOf("a", "b"), file);
    s.importSeen(modelOf("a", "b"), { skipped: [A, C], partial: true }).save();
    expect(s.items).toEqual(["a.t@a+", "a.x@a+", "a.z@a", "b.y@b+"]);
    expect(s.undo().save().items).toEqual(["a.t@a+", "a.x@a+", "b.y@b+"]);
  });
  test("見るのに別の権限が要る種類だけを残す", () => {
    const file = recordOf(modelOf("a"), A, trigger("a", "t"), ROUTINE);
    const s = new Session(modelOf("a"), file);
    expect(s.importSeen(modelOf("a"), { skipped: [], unsure: ["trigger"] }).save().items).toEqual(["a.t@a"]);
    // 取り入れるときも、合わせるときも同じ
    const other = otherOf(modelOf("a"), [], { unsure: ["trigger", "routine"] });
    expect(new Session(modelOf("a"), file).adopt(other, ["a"]).save().items).toEqual([
      "a.t@a",
      "f@undefined",
    ]);
    expect(fitTo(file, modelOf("a"), other, new Map())).toMatchObject({ gone: 1 });
  });
  test("調べていないことは、すべてを合わせるときに足す。選んで取り入れるときは、そのテーブルの分だけ", () => {
    const unchecked = (table?: string): Skipped => ({
      ...{ code: "notChecked", detail: { code: "noPrivilege" }, table },
      name: table === undefined ? "trigger" : `${table}.WITHOUT OVERLAPS`,
    });
    const period = (table: string): Skipped => ({
      ...{ code: "period", name: `${table}.p`, detail: "PERIOD FOR p (s, e)", table },
    });
    const both = modelOf("a", "b");
    const seen = [unchecked(), unchecked("a"), unchecked("b"), period("a"), period("b")];
    const fit = (file: NotImported | undefined, owners?: ReadonlySet<string>) => {
      const { set, added, gone } = fitTo(file, both, otherOf(both, seen), new Map(), owners);
      return { added, gone, unchecked: set.items.filter((i) => i.code === "notChecked").map((i) => i.name) };
    };
    const [a, b] = ["a.WITHOUT OVERLAPS", "b.WITHOUT OVERLAPS"];
    // 記録からは、前に調べたかどうかが分からない
    const all = [a, b, "trigger"];
    expect(fit(recordOf(both)).unchecked.sort()).toEqual(all);
    expect(fit(recordOf(both, period("a")))).toEqual({
      added: 4,
      gone: 0,
      unchecked: expect.arrayContaining(all),
    });
    // その種類の定義が記録にあれば、前に調べてある
    const key: Skipped = { code: "constraint", name: "a.u", detail: "WITHOUT OVERLAPS", table: "a" };
    expect(fit(recordOf(both, trigger("a", "t"), key)).unchecked).toEqual([b]);
    expect(fit(recordOf(both, trigger("a", "t"), { ...key, detail: "DEFERRABLE" })).unchecked.sort()).toEqual(
      [a, b],
    );
    expect(fit(recordOf(both, period("a")), new Set(["b"]))).toEqual({ added: 2, gone: 0, unchecked: [b] });
    // 取り入れるテーブルは、前に調べてあっても、今の定義は調べていない。キーが変わっているかもしれない
    expect(fit(recordOf(both, period("a")), new Set(["a"])).unchecked).toEqual([a]);
    expect(fit(recordOf(both, period("a"), key), new Set(["a"])).unchecked).toEqual([a]);
    expect(fit(undefined).unchecked.sort()).toEqual(all);
    // 調べていないと書いてある記録を、同じ利用者で合わせても、なくなったことにはしない
    expect(fit(recordOf(both, ...seen))).toMatchObject({ added: 0, gone: 0 });
  });
  test("調べていないことを足したあとは、同じ相手で合わせても変わらない。理由が変わっても、印は残る", () => {
    const model = modelOf("a");
    const unchecked = (code: "noPrivilege" | "queryFailed"): Skipped => ({
      ...{ code: "notChecked", name: "trigger", detail: { code } },
    });
    const fit = (file: NotImported, ...skipped: Skipped[]) => {
      const { set, ...counts } = fitTo(
        file,
        model,
        otherOf(model, skipped, { unsure: ["trigger"] }),
        new Map(),
      );
      return { counts, file: applyChange(file, { renamed: [], set }) as NotImported };
    };
    const same = { added: 0, changed: 0, gone: 0 };
    const first = fit(recordOf(model), unchecked("noPrivilege"));
    expect(first.counts).toEqual({ ...same, added: 1 });
    const marked = markAll(first.file);
    const again = fit(marked, unchecked("noPrivilege"));
    expect(again).toEqual({ counts: same, file: marked });
    const other = fit(marked, unchecked("queryFailed"));
    expect([other.counts, brief(other.file.notImported)]).toEqual([same, ["trigger@undefined+"]]);
  });
  test.each([
    ["privileges", undefined],
    ["a.WITHOUT OVERLAPS", "a"],
  ])("調べていないことは、調べられるまで残し、調べられたら必ず除く: %s", (name, table) => {
    const item: Skipped = { ...{ code: "notChecked", name, detail: { code: "oldExport" } }, table };
    const file = recordOf(modelOf("a"), item);
    const after = (seen: Pick<Other, "partial" | "unsure">, ...skipped: Skipped[]) => {
      const other = otherOf(modelOf("a"), skipped, seen);
      const { gone } = fitTo(file, modelOf("a"), other, new Map());
      const items = new Session(modelOf("a"), file)
        .importSeen(modelOf("a"), { skipped, ...seen })
        .save().items;
      return { gone, left: items.filter((i) => i.startsWith(name)).length };
    };
    const [stays, goes] = [
      { gone: 0, left: 1 },
      { gone: 1, left: 0 },
    ];
    expect(after({ partial: true })).toEqual(stays);
    expect(after({})).toEqual(goes);
    // 前とは違う理由で、まだ調べられない
    expect(after({ unsure: ["privileges"] })).toEqual(table === undefined ? stays : goes);
    expect(
      after({ unsure: ["constraint", "primaryKey"] }, { ...item, detail: { code: "noPrivilege" } }),
    ).toEqual(stays);
    // ほかのテーブルでは見えないだけで、このテーブルのキーは見えた
    const key: Skipped = { code: "primaryKey", name: "a.PRIMARY", detail: "WITHOUT OVERLAPS", table: "a" };
    expect(after({ unsure: ["constraint", "primaryKey"] }, key)).toEqual(goes);
  });
  test("SQLite のファイルに、反映していない変更があるかもしれなければ残す", () => {
    const wal: Skipped = { code: "wal", name: "", detail: { code: "unappliedChanges" } };
    const s = new Session(modelOf("a"), recordOf(modelOf("a"), A));
    expect(s.import(modelOf("a"), wal).save().items).toEqual(["a.x@a"]);
  });
  test("BigQuery のファイルはテーブルごとなので、取り込めないテーブルは、ファイルがなくても残す", () => {
    const bigquery = (...names: string[]): Model => ({ ...modelOf(...names), database: "bigquery" });
    const outside: Skipped = { code: "externalTable", name: "ext", detail: "" };
    const other = otherOf(bigquery("a"), []);
    expect(fitTo(recordOf(bigquery("a"), outside, A), bigquery("a"), other, new Map())).toMatchObject({
      gone: 1,
      set: { known: ["note:check:a.x"] },
    });
  });
  test("BigQuery で取り込めなかったものを、テーブルに作り直したか、別の種類にしたら、除く", () => {
    const bigquery = (...names: string[]): Model => ({ ...modelOf(...names), database: "bigquery" });
    const outside = (code: "externalTable" | "snapshot"): Skipped => ({ code, name: "ext", detail: "" });
    const before = recordOf(bigquery("a"), outside("externalTable"));
    const ids = (s: Session) => s.file?.notImported.map((i) => i.id);
    const again = (model: Model, ...skipped: Skipped[]) =>
      ids(new Session(bigquery("a"), before).import(model, ...skipped).save());
    expect(again(bigquery("a"))).toEqual(["note:externalTable:ext"]);
    expect(again(bigquery("a", "ext"))).toEqual([]);
    expect(again(bigquery("a"), outside("snapshot"))).toEqual(["note:snapshot:ext"]);
    // ほかのデータセットのものは、名前にデータセットが付く。そのデータセットを取り込んだら、除く
    const other: Skipped = { code: "otherDataset", name: "d2.x", detail: "" };
    const elsewhere = (schema: string) =>
      ids(
        new Session(bigquery("x"), recordOf(bigquery("x"), other))
          .import({ ...bigquery("x"), schema })
          .save(),
      );
    expect(elsewhere("d1")).toEqual(["note:otherDataset:d2.x"]);
    expect(elsewhere("d2")).toEqual([]);
    expect(fitTo(before, bigquery("a", "ext"), otherOf(bigquery("a", "ext"), []), new Map()).gone).toBe(1);
  });
  test("図からなくなったテーブルの分は残さない", () => {
    const s = new Session(modelOf("a", "b"), recordOf(modelOf("a", "b"), A, B));
    expect(s.importSeen(modelOf("a"), { skipped: [], partial: true }).save().items).toEqual(["a.x@a"]);
  });
  test("図での改名が、取り込みで DB の名前に戻っても、持ち主を見失わない", () => {
    const s = new Session(modelOf("a"), markAll(recordOf(modelOf("a"), A))).rename("a", "t");
    s.importSeen(modelOf("a"), { skipped: [], partial: true });
    expect(s.save().items).toEqual(["a.x@a+"]);
    const saved = new Session(modelOf("a"), markAll(recordOf(modelOf("a"), A))).rename("a", "t").save();
    saved.importSeen(modelOf("a"), { skipped: [], partial: true });
    expect(saved.save().items).toEqual(["a.x@a+"]);
  });
  test("テーブルに付かないものは、同じ名前のテーブルがあるときだけ残す", () => {
    const start = () => new Session(modelOf("a", "b"), recordOf(modelOf("a", "b"), ROUTINE));
    const seen = { skipped: [], partial: true } as const;
    expect(start().importSeen(modelOf("a", "c"), seen).save().items).toEqual(["f@undefined"]);
    expect(start().importSeen(modelOf("c", "d"), seen).save().items).toEqual([]);
  });
  test("別の種類の DB のものは残さない", () => {
    const file: NotImported = { ...recordOf(modelOf("a"), A, ROUTINE), database: "mysql" };
    const s = new Session(modelOf("a"), file).importSeen(modelOf("a"), { skipped: [], partial: true });
    expect(s.save().items).toEqual([]);
  });
  test("全部が見えていれば、なくなったものは消す", () => {
    const s = new Session(modelOf("a"), recordOf(modelOf("a"), A, ROUTINE));
    expect(s.import(modelOf("a"), C).save().items).toEqual(["a.z@a"]);
  });
});

const otherOf = (model: Model, skipped: Skipped[], more: Partial<Other> = {}): Other => ({
  ...{ model, skipped, theirs: { kind: "database", database: "postgresql" } },
  ...more,
});

describe("比べて取り入れる", () => {
  const found = () => recordOf(modelOf("a", "b"), A, B);
  test("取り入れたテーブルの分だけを新しくする", () => {
    const other = otherOf(modelOf("a", "b"), [C, check("b", "new")]);
    expect(new Session(modelOf("a", "b"), found()).adopt(other, ["a"]).save().items).toEqual([
      "a.z@a",
      "b.y@b",
    ]);
  });
  test("抜けのない DB をすべて取り込んだあとは、記録がなかったときの続きではない", () => {
    const s = new Session(modelOf("a", "b")).import(modelOf("a", "b"), A, B).save().undo().save();
    expect(s.items).toEqual([]);
    s.import(modelOf("a", "b")).save();
    s.adopt(otherOf(modelOf("a", "b"), [A]), ["a"]).save();
    expect(s.items).toEqual(["a.x@a"]);
  });
  test("DB と図で改名して空いた名前に、同じ名前の制約を持つテーブルを作っても、前のものを失わない", () => {
    const file = markAll(recordOf(modelOf("a"), A));
    const other = otherOf(modelOf("old", "a"), [check("old", "x"), A]);
    const s = new Session(modelOf("a"), file).rename("a", "old").save();
    s.adopt(other, ["a"], undefined, modelOf("old", "a")).save();
    // 前のものの「対応済み」は、新しいものには付けない
    expect(s.items).toEqual(["a.x@a", "a.x@old+"]);
    // 図で消した名前に改名しても、読める記録のまま、どちらも残る
    const reused = new Session(s.saved, s.file).edit((m) => ({ ...m, tables: modelOf("old").tables }));
    expect(reused.rename("old", "a").save().items).toEqual(["a.x@a", "a.x@a+"]);
    // 残りも取り入れると、DB のとおりになる
    expect(s.adopt(other, ["old"]).save().items).toEqual(["a.x@a", "old.x@old"]);
    expect(s.undo().undo().save().items).toEqual(["a.x@old+"]);
  });
  test("同じ名前のものが、ほかで先に足されていても、どちらも残す", () => {
    const s = new Session(modelOf("old", "a", "b"), recordOf(modelOf("old", "a", "b"), B));
    s.adopt(otherOf(modelOf("a"), [A]), ["a"]);
    const [theirs] = itemsFrom(modelOf("a"), [A]) as [NotImportedItem];
    s.file = { ...(s.file as NotImported), notImported: [{ ...theirs, table: "old", handled: true }] };
    expect(s.save().items).toEqual(["a.x@a", "a.x@old+", "b.y@b"]);
  });
  test("見えていないかもしれなければ、消さない", () => {
    const other = otherOf(modelOf("a", "b"), [C], { partial: true });
    expect(new Session(modelOf("a", "b"), found()).adopt(other, ["a"]).save().items).toEqual([
      "a.x@a",
      "a.z@a",
      "b.y@b",
    ]);
  });
  test("相手での名前を、こちらの名前に直す", () => {
    const other = otherOf(modelOf("old"), [check("old", "k")]);
    const s = new Session(modelOf("a", "b"), found()).adopt(other, ["a"], new Map([["a", "old"]]));
    expect(s.save().items).toEqual(["b.y@b", "old.k@a"]);
  });
  test("記録がなければ、一部だけの記録は作らない。保存していない取り込みがあれば、足す", () => {
    const other = otherOf(modelOf("a", "b"), [C, B]);
    expect(new Session(modelOf("a", "b")).adopt(other, ["a"]).change).toBeUndefined();
    const s = new Session(modelOf("a", "b")).import(modelOf("a", "b"), A, B).adopt(other, ["a"]);
    expect(s.save().items).toEqual(["a.z@a", "b.y@b"]);
  });
  test("記録がなかったときの取り込みを元に戻したあとも、作らない。保存をはさんでも同じ", () => {
    const other = otherOf(modelOf("a", "b"), [A, B]);
    const start = () => new Session(modelOf("a", "b")).import(modelOf("a", "b"), A, B).save().undo();
    expect(start().adopt(other, ["a"]).save().items).toEqual([]);
    expect(start().save().adopt(other, ["a"]).change).toBeUndefined();
  });
  test("抜けがなくなって空になった記録には、取り入れた分を足す", () => {
    const other = otherOf(modelOf("a", "b"), [A]);
    const s = new Session(modelOf("a", "b"), found()).import(modelOf("a", "b")).save();
    expect(s.items).toEqual([]);
    expect(s.adopt(other, ["a"]).save().items).toEqual(["a.x@a"]);
    const opened = new Session(modelOf("a", "b"), recordOf(modelOf("a", "b")));
    expect(opened.adopt(other, ["a"]).save().items).toEqual(["a.x@a"]);
  });
  test("変換したモデルでは、変換する前の DB のものを、変換した先にないだけでは消さない", () => {
    const file: NotImported = { ...found(), database: "mysql" };
    const s = new Session(modelOf("a", "b"), file).adopt(otherOf(modelOf("a", "b"), [C]), ["a"]).save();
    expect(s.items).toEqual(["a.x@a", "a.z@a", "b.y@b"]);
    expect(s.file?.database).toBe("mysql");
  });
  test("改名を保存しないまま取り入れても、ほかのテーブルのものは変えない", () => {
    const s = new Session(modelOf("a", "b"), found()).rename("a", "t").rename("b", "a");
    s.adopt(otherOf(modelOf("t", "a"), [check("t", "x", "変わった"), check("a", "y", "b.y")]), ["t"]);
    expect(s.save().items).toEqual(["b.y@a", "t.x@t"]);
  });
  test("読めなかった記録を直して元に戻したあとの取り入れでも、直した記録を減らさない", () => {
    const s = new Session(modelOf("a", "b"), found());
    s.isBroken = true;
    s.import(modelOf("a", "b"), A).save().isBroken = false;
    s.undo().adopt(otherOf(modelOf("a", "b"), [A, B]), ["a"]);
    expect(s.save().items).toEqual(["a.x@a", "b.y@b"]);
  });
  test("別のモデルのファイルからでは、変わらない", () => {
    const other = otherOf(modelOf("a"), [], { theirs: { kind: "model", database: "postgresql" } });
    expect(new Session(modelOf("a", "b"), found()).adopt(other, ["a"]).change).toBeUndefined();
  });
});

describe("今の DB に合わせる", () => {
  const mine = modelOf("a", "b", "c");
  const count = (...args: Parameters<typeof fitTo>) => {
    const { added, changed, gone } = fitTo(...args);
    return [added, changed, gone];
  };
  test("増えたもの、変わったもの、なくなったものを数える", () => {
    const found = recordOf(mine, A, B);
    expect(count(found, mine, otherOf(mine, [A, B]), new Map())).toEqual([0, 0, 0]);
    const other = otherOf(mine, [check("a", "x", "変わった"), C]);
    expect(count(found, mine, other, new Map())).toEqual([1, 1, 1]);
    expect(count(found, mine, { ...other, partial: true }, new Map())).toEqual([1, 1, 0]);
    const next = applyChange(found, { renamed: [], set: fitTo(found, mine, other, new Map()).set });
    expect(brief(next?.notImported)).toEqual(["a.x@a", "a.z@a"]);
  });
  test("どちらかにしかないテーブルのものは、数えず、変えない", () => {
    const found = recordOf(modelOf("a", "b", "gone"), B, check("gone", "k"));
    const other = otherOf(modelOf("a", "extra"), [check("extra", "k")]);
    const { set, ...counts } = fitTo(found, mine, other, new Map());
    expect(counts).toEqual({ added: 0, changed: 0, gone: 0 });
    expect(set).toMatchObject({ known: [], items: [] });
  });
  test("テーブルに付かないものも数える", () => {
    const routine: Skipped = { code: "routine", name: "f", detail: "" };
    expect(count(undefined, mine, otherOf(mine, [routine]), new Map())).toEqual([1, 0, 0]);
    expect(count(recordOf(mine, routine), mine, otherOf(mine, []), new Map())).toEqual([0, 0, 1]);
  });
  test("持ち主が図になくても、相手にあるものは、なくなったとはみなさない", () => {
    const found = recordOf(mine, { code: "check", name: "new.k", detail: "k" });
    const other = otherOf(modelOf("a", "b", "c", "new"), [check("new", "k")]);
    expect(count(found, mine, other, new Map())).toEqual([0, 0, 0]);
  });
  test("変換する前の DB のものが残っている間は、種類を変えない", () => {
    const found: NotImported = { ...recordOf(mine, A, B), database: "mysql" };
    const all = fitTo(found, mine, otherOf(mine, []), new Map());
    expect(all.set.database).toBe("postgresql");
    expect(fitTo(found, mine, otherOf(mine, []), new Map(), new Set(["a"])).set.database).toBe("mysql");
  });
});

describe("控えから戻す", () => {
  let base: Model;
  beforeEach(() => {
    base = startLineage(modelOf("a", "b"));
  });
  test("入れ替えた改名と、取り込みの分を引き継ぐ", () => {
    const renamed: [string, string][] = [
      ["a", "b"],
      ["b", "a"],
    ];
    const present = followAs(base, modelOf("b", "a", "new"), renamed);
    expect([...renamesBetween(present, base).tables]).toEqual([
      ["b", "a"],
      ["a", "b"],
    ]);
    expect(changeFor(base, present)).toEqual({
      renamed: [
        ["a", "b"],
        ["b", "a"],
      ],
    });
    const set = { database: "postgresql" as const, known: ["k"], items: itemsFrom(present, [A]) };
    restoreRecord(base, present, set);
    expect(changeFor(base, present)).toEqual({ renamed, set });
    const next = follow(present, (m) => renameTable(m, "a", "z"));
    keepRecord(present, next);
    expect(changeFor(base, next)?.set?.items.map((i) => i.table)).toEqual(["z"]);
  });
  test("改名して空いた名前に作ったものは、別のもの", () => {
    const present = followAs(base, modelOf("t", "a", "b"), [["a", "t"]]);
    expect([...renamesBetween(present, base).tables]).toEqual([["t", "a"]]);
  });
});

test("持ち主の分からないものがほかで足されていても、同じ id を 2 つ書かない", () => {
  const at = (id: string, table?: string): NotImportedItem => ({
    ...{ id, code: "check", name: "a.x", details: [] },
    ...(table === undefined ? {} : { table }),
  });
  const found: NotImported = { formatVersion: 1, database: "postgresql", notImported: [at("z")] };
  const set = { database: "postgresql" as const, known: ["k"], items: [at("k", "old"), at("k#2", "a")] };
  const after = applyChange(found, { renamed: [], set })?.notImported ?? [];
  expect(after.map((i) => i.table).sort()).toEqual(["a", "old"]);
  expect(new Set(after.map((i) => i.id)).size).toBe(2);
});
