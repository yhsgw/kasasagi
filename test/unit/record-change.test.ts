// 取り込んだ分を、保存するまで画面で覚えておくところ。元に戻す、やり直す、改名、控えから戻す。
import { beforeEach, describe, expect, test } from "vitest";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { follow, followAs, renamesBetween, startLineage } from "../../src/core/compare/lineage.ts";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { renameTable } from "../../src/core/edit.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import {
  applyChange,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
  UNREAD,
} from "../../src/core/not-imported.ts";
import { fitTo } from "../../src/core/not-imported-fit.ts";
import {
  changeFor,
  keepRecord,
  recordAdoption,
  recordImport,
  recordWritten,
  restoreRecord,
} from "../../src/web/record-change.ts";

const modelOf = (...names: string[]): Model => ({
  ...emptyModel("m", "postgresql"),
  tables: names.map((name) => ({ name, columns: [{ name: "id", type: "integer" }] })),
});
const check = (table: string, name: string, detail = name): Skipped => ({
  ...{ code: "check", name: `${table}.${name}`, detail, table },
});
const recordOf = (model: Model, ...skipped: Skipped[]): NotImported => ({
  ...{ formatVersion: 1, database: model.database, notImported: itemsFrom(model, skipped) },
});
const brief = (items: readonly NotImportedItem[] = []) =>
  items.map((i) => `${i.name}@${i.table}${i.handled ? "+" : ""}`).sort();

/** 画面とファイルの代わり。画面と同じ順に呼ぶ */
class Session {
  saved: Model;
  present: Model;
  file: NotImported | undefined;
  /** ファイルが壊れている */
  isBroken = false;
  private readonly past: Model[] = [];
  constructor(model: Model, file?: NotImported) {
    this.saved = this.present = startLineage(model);
    this.file = file;
  }
  private go(next: Model): this {
    keepRecord(this.present, next);
    this.past.push(this.present);
    this.present = next;
    return this;
  }
  edit = (change: (m: Model) => Model) => this.go(follow(this.present, change));
  rename = (from: string, to: string) => this.edit((m) => renameTable(m, from, to));
  redo(next: Model): this {
    this.past.push(this.present);
    this.present = next;
    return this;
  }
  /** 画面から記録を書き換えた */
  write(...items: NotImportedItem[]): this {
    this.file = { formatVersion: 1, database: this.saved.database, notImported: items };
    recordWritten(this.saved, this.file);
    return this;
  }
  get step() {
    return { saved: this.saved, present: this.present, found: this.isBroken ? UNREAD : this.file };
  }
  import(model: Model, ...skipped: Skipped[]): this {
    const next = follow(this.present, () => model);
    recordImport({ ...this.step, next }, skipped);
    return this.go(next);
  }
  adopt(other: Other, owners: string[], tables = new Map<string, string>()): this {
    const next = follow(this.present, (m) => ({ ...m }));
    recordAdoption({ ...this.step, next }, other, tables, new Set(owners));
    return this.go(next);
  }
  undo(): this {
    this.present = this.past.pop() as Model;
    return this;
  }
  get change() {
    return changeFor(this.saved, this.present);
  }
  save(): this {
    if (this.change && !this.isBroken) this.file = applyChange(this.file, this.change);
    this.saved = this.present;
    return this;
  }
  get items() {
    return brief(this.file?.notImported);
  }
}
const [A, B, C] = [check("a", "x"), check("b", "y"), check("a", "z")];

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
