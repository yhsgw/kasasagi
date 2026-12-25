// 開いている間の改名を、編集の記録から確実に求める。
import { describe, expect, test } from "vitest";
import { type Comparison, compareModels } from "../../src/core/compare/diff.ts";
import { follow, renamesBetween, startLineage } from "../../src/core/compare/lineage.ts";
import * as edit from "../../src/core/edit.ts";
import { type History, record, redo, startHistory, undo } from "../../src/core/history.ts";
import { emptyModel, type Model, type Table } from "../../src/core/model.ts";

const table = (name: string, ...columns: string[]): Table => ({
  name,
  columns: columns.map((c) => ({ name: c, type: "integer" })),
});
const start = (): Model => ({
  ...emptyModel("x"),
  tables: [table("a", "id", "x", "y"), table("b", "id", "z")],
  relations: [
    {
      name: "fk",
      parent: { table: "a", columns: ["id"] },
      child: { table: "b", columns: ["z"] },
      childCardinality: "0..n",
    },
  ],
});

/** 画面と同じ順に、編集、元に戻す、やり直しを行う */
class Session {
  readonly opened: Model;
  history: History<Model>;
  constructor(model: Model) {
    this.opened = startLineage(model);
    this.history = startHistory(model);
  }
  get now(): Model {
    return this.history.present;
  }
  edit(change: (m: Model) => Model, merge = false): this {
    this.history = record(this.history, follow(this.now, change), merge);
    return this;
  }
  undo(times = 1): this {
    for (let i = 0; i < times; i++) this.history = undo(this.history);
    return this;
  }
  redo(times = 1): this {
    for (let i = 0; i < times; i++) this.history = redo(this.history);
    return this;
  }
  since(before = this.opened): string[] {
    return brief(
      compareModels(this.now, before, { from: "model", renames: renamesBetween(this.now, before) }),
    );
  }
}
const brief = ({ differences }: Comparison) =>
  differences.map((d) => `${d.op} ${d.id}${d.op === "rename" ? ` ${d.theirs}→${d.mine}` : ""}`);
const table2 = (from: string, to: string) => (m: Model) => edit.renameTable(m, from, to);
const column = (t: string, from: string, to: string) => (m: Model) => edit.renameColumn(m, t, from, to);

test("テーブル、カラム、ビューの改名は、必ず改名と出る。使っているところは、違いにならない", () => {
  const s = new Session(edit.addView(start(), { x: 0, y: 0 }).model);
  s.edit(table2("a", "a2"))
    .edit(column("a2", "id", "key"))
    .edit((m) => edit.renameView(m, "view_1", "v"))
    .edit((m) => edit.setViewColumns(m, "v", [{ name: "p" }, { name: "q", logicalName: "Q" }]));
  expect(s.since()).toEqual([
    "rename table:a2:name a→a2",
    "rename column:a2.key:name id→key",
    "rename view:v:name view_1→v",
    "change view:v:columns",
  ]);
  const before = s.now;
  s.edit((m) => edit.renameViewColumn(m, "v", "q", "r"));
  expect(s.since(before)).toEqual(["rename column:v.r:name q→r"]);
  // SELECT 文から読み直して入れ替えたカラムは、改名とは言い切れない
  s.edit((m) => edit.setViewColumns(m, "v", [{ name: "p" }, { name: "s", logicalName: "Q" }]));
  expect(s.since(before)).toEqual(["change view:v:columns"]);
});

test("名前のほかも全部変えても、改名と出る", () => {
  const s = new Session(start());
  s.edit(column("a", "x", "zzz"))
    .edit((m) => edit.updateColumn(m, "a", "zzz", { type: "text", logicalName: "別", default: "'q'" }))
    .edit((m) => edit.moveColumn(m, "a", "zzz", 1))
    .edit(table2("a", "qqq"))
    .edit((m) => edit.deleteColumn(m, "qqq", "y"))
    .edit((m) => edit.addColumn(m, "qqq"));
  const found = s.since();
  expect(found).toContain("rename table:qqq:name a→qqq");
  expect(found).toContain("rename column:qqq.zzz:name x→zzz");
  expect(found).toContain("add column:qqq.y");
  expect(found).toContain("remove column:qqq.column_1");
});

test("履歴の上限を超えても、改名を忘れない", () => {
  const s = new Session(start()).edit(table2("a", "first")).edit(column("first", "x", "x1"));
  for (let i = 0; i < 500; i++) s.edit((m) => edit.updateTable(m, "b", { comment: String(i) }));
  expect(s.history.past.length).toBe(200);
  for (let i = 0; i < 250; i++) s.edit(column("first", i === 0 ? "x1" : `n${i - 1}`, `n${i}`));
  const renamed = ["rename table:first:name a→first", "rename column:first.n249:name x→n249"];
  for (const id of renamed) expect(s.since()).toContain(id);
  // 戻せるだけ戻しても、その時点の改名が分かる
  s.undo(200);
  expect(s.since()).toContain("rename column:first.n49:name x→n49");
  s.redo(200);
  for (const id of renamed) expect(s.since()).toContain(id);
});

test("元に戻す、やり直す、戻してから別の編集をする", () => {
  const s = new Session(start()).edit(table2("a", "a2")).edit(column("a2", "x", "x2"));
  s.undo();
  expect(s.since()).toEqual(["rename table:a2:name a→a2"]);
  s.undo();
  expect(s.since()).toEqual([]);
  s.redo(2);
  expect(s.since()).toEqual(["rename table:a2:name a→a2", "rename column:a2.x2:name x→x2"]);
  s.undo(2).edit(table2("b", "b2"));
  expect(s.since()).toEqual(["rename table:b2:name b→b2"]);
});

test("名前を元に戻せば、違いはない", () => {
  const s = new Session(start())
    .edit(table2("a", "t"))
    .edit(column("t", "x", "q"))
    .edit(table2("t", "a"))
    .edit(column("a", "q", "x"));
  expect(s.since()).toEqual([]);
});

test("名前の入れ替えは、2 つの改名になる", () => {
  const s = new Session(start())
    .edit(column("a", "x", "tmp"))
    .edit(column("a", "y", "x"))
    .edit(column("a", "tmp", "y"));
  expect(s.since().sort()).toEqual(["rename column:a.x:name y→x", "rename column:a.y:name x→y"]);
});

describe("使い回した名前", () => {
  test("消したものの名前を付けると、削除と改名の両方が出る", () => {
    const s = new Session(start())
      .edit((m) => edit.deleteColumn(m, "a", "x"))
      .edit(column("a", "y", "x"))
      .edit((m) => edit.deleteTable(m, "b"))
      .edit(table2("a", "b"));
    const found = s.since();
    expect(found).toContain("rename table:b:name a→b");
    expect(found).toContain("rename column:b.x:name y→x");
    expect(found.filter((d) => d.startsWith("add table:b"))).toHaveLength(1);
    expect(found.filter((d) => d.startsWith("add column:b.x"))).toHaveLength(1);
  });

  test("同じ id が 2 つできない。一覧の行を取り違えないように", () => {
    const relation = { parent: "b", child: "b", pairs: [{ parent: "id", child: "x" }] };
    const s = new Session(start())
      .edit((m) => edit.deleteTable(m, "b"))
      .edit(table2("a", "b"))
      .edit((m) => {
        const { model, key } = edit.addRelation(m, relation);
        return edit.updateRelation(model, key, { name: "fk" }).model;
      });
    const ids = s.since().filter((d) => d.includes("relation"));
    expect(ids).toEqual(["add relation:b.fk:reused", "remove relation:b.fk"]);
  });

  test("消したテーブルのリレーションとインデックスも、残ったものと取り違えない", () => {
    const index = (columns: string[]) => ({ name: "i", columns: columns.map((name) => ({ name })) });
    const before = edit.putIndex(start(), "a", 0, index(["x"]));
    const s = new Session(before)
      .edit((m) => edit.putIndex(m, "a", 0, index(["y"])))
      .edit((m) => edit.deleteColumn(m, "a", "x"))
      .edit(column("a", "y", "x"));
    // どちらも (x) に見えるが、中身のカラムは違う
    expect(s.since()).toContain("change index:a.i");

    const t = new Session(start()).edit((m) => edit.deleteTable(m, "b")).edit(table2("a", "b"));
    expect(t.since()).toContain("rename table:b:name a→b");
    expect(t.since().filter((d) => d.includes("relation"))).toHaveLength(1);
  });

  test("改名したあとの古い名前で作ったものは、追加と出る", () => {
    const s = new Session(start())
      .edit(table2("a", "old"))
      .edit((m) => ({ ...m, tables: [...m.tables, table("a", "id", "x", "y")] }));
    expect(s.since()).toEqual(["remove table:a", "rename table:old:name a→old"]);
  });

  test("消して、同じ名前で作り直したものは、中身を比べる", () => {
    const s = new Session(start())
      .edit((m) => edit.deleteColumn(m, "a", "y"))
      .edit((m) => edit.addColumn(m, "a"))
      .edit(column("a", "column_1", "y"));
    expect(s.since()).toEqual(["change column:a.y:type"]);
  });
});

test("最後に保存したときと比べると、そのあとの改名だけが出る", () => {
  const s = new Session(start())
    .edit(table2("a", "a2"))
    .edit((m) => edit.addColumn(m, "a2"))
    .edit(column("a2", "column_1", "memo"));
  const saved = s.now;
  s.edit(column("a2", "memo", "note")).edit(table2("a2", "a3"));
  expect(s.since(saved)).toEqual(["rename table:a3:name a2→a3", "rename column:a3.note:name memo→note"]);
  // 保存したところより前に戻すと、向きが逆の改名になる
  s.undo(4);
  expect(s.since(saved)).toEqual(["add column:a2.memo"]);
  s.undo();
  expect(s.since(saved)).toEqual(["rename table:a:name a2→a", "add column:a.memo"]);
});

test("取り込みで全部が入れ替わったら、名前が同じものを同じとみなす", () => {
  const s = new Session(start()).edit(() => ({ ...emptyModel("x"), tables: [table("a", "id", "q", "y")] }));
  expect(s.since()).toEqual(["add table:b", "add column:a.x", "remove column:a.q", "add relation:b.fk"]);
});

test("断られた編集のあとも、記録はずれない", () => {
  const s = new Session(start());
  expect(() =>
    follow(s.now, (m) => {
      edit.renameTable(m, "a", "c");
      throw new edit.EditError("断る");
    }),
  ).toThrow(edit.EditError);
  s.edit((m) => edit.updateTable(m, "a", { comment: "x" }));
  expect(s.since()).toEqual(["change table:a:description"]);
});

test("でたらめに 300 回編集しても、記録した改名がすべて改名と出る", () => {
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  for (let round = 0; round < 30; round++) {
    const s = new Session(start());
    /** 今の名前から、開いたときの名前を引く。編集と別に数える */
    let names = new Map<string, string | undefined>();
    for (const t of s.now.tables)
      for (const c of t.columns) names.set(`${t.name}.${c.name}`, `${t.name}.${c.name}`);
    const past: (typeof names)[] = [];
    for (let i = 0; i < 300; i++) {
      const t = s.now.tables[pick(s.now.tables.length)] as Table;
      const c = t.columns[pick(t.columns.length)]?.name;
      const free = `n${pick(12)}`;
      const move = (from: string, to: string) =>
        new Map([...names].map(([k, v]) => [k === from ? to : k, v] as const));
      const kind = pick(6);
      if (kind === 0 && past.length > 0) {
        s.undo();
        names = past.pop() as typeof names;
        continue;
      }
      let next = names;
      let change: ((m: Model) => Model) | undefined;
      if (kind <= 2 && c && !t.columns.some((x) => x.name === free)) {
        change = column(t.name, c, free);
        next = move(`${t.name}.${c}`, `${t.name}.${free}`);
      } else if (kind === 3 && !s.now.tables.some((x) => x.name === free)) {
        change = table2(t.name, free);
        next = new Map(
          [...names].map(([k, v]) => [k.startsWith(`${t.name}.`) ? k.replace(t.name, free) : k, v]),
        );
      } else if (kind === 4 && c && t.columns.length > 1) {
        change = (m) => edit.deleteColumn(m, t.name, c);
        next = new Map([...names].filter(([k]) => k !== `${t.name}.${c}`));
      } else if (kind === 5 && !t.columns.some((x) => x.name === "column_1")) {
        change = (m) => edit.addColumn(m, t.name);
        next = new Map([...names, [`${t.name}.column_1`, undefined]]);
      }
      if (!change) continue;
      past.push(names);
      if (past.length > 200) past.shift();
      s.edit(change);
      names = next;
    }
    const { tables, columns } = renamesBetween(s.now, s.opened);
    for (const [now, before] of names) {
      const [t, c] = now.split(".") as [string, string];
      const found = columns.get(t)?.get(c);
      if (before === undefined) expect(found).toBeUndefined();
      else {
        const [table, name] = before.split(".") as [string, string];
        expect(tables.get(t) ?? t).toBe(table);
        expect(found ?? c).toBe(name);
      }
    }
  }
});
