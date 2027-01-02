// 取り込めなかったものの記録から、理由なく消えるものがないことを、無作為の操作で確かめる。
// 定義には、作ったときに決まる番号を付けておき、DB で改名しても、同じ名前で作り直しても、どれが消えたかが分かるようにする。
import { expect, test } from "vitest";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { renameTable } from "../../src/core/edit.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { applyChange, type NotImported, type NotImportedItem } from "../../src/core/not-imported.ts";
import { fitTo, type Seen } from "../../src/core/not-imported-fit.ts";
import { random } from "../generate.ts";
import { Session } from "../record-session.ts";

type Kind = "check" | "trigger";
interface Made {
  id: string;
  name: string;
  /** 制約とトリガーの名前から、種類と番号 */
  defs: Map<string, { kind: Kind; uid: string }>;
}
const NAMES = ["a", "b", "c", "d"];
const DEFS = ["x", "y"];
const uidOf = (i: NotImportedItem) => String(i.details[0]);

/** 使い捨ての DB と、それを読み込む画面を、seed で決まる順に動かす。理由なく消えたものがあれば投げる */
function play(seed: number, count: Record<string, number>): void {
  const rand = random(seed);
  const below = (n: number) => Math.floor(rand() * n);
  const pick = <T>(all: readonly T[]): T | undefined => all[below(all.length)];
  let serial = 0;
  const db = new Map<string, Made>();
  const routines = new Map<string, string>();
  const log: string[] = [];

  const free = (taken: Iterable<string>) => pick(NAMES.filter((n) => ![...taken].includes(n)));
  const dbNames = () => [...db.values()].map((t) => t.name);
  const create = () => {
    const name = free(dbNames());
    if (name === undefined) return;
    const made: Made = { id: `t${++serial}`, name, defs: new Map() };
    db.set(made.id, made);
    for (const d of DEFS) if (below(3) > 0) define(made, d);
  };
  const define = (t: Made, name: string) =>
    t.defs.set(name, { kind: below(2) ? "check" : "trigger", uid: `u${++serial}` });
  create();
  create();
  routines.set("f", "u0");

  /** 読んだ DB。hides なら一部が見えず、limited なら、トリガーと関数だけが見えない */
  const look = (): Seen & { partial?: true; isWhole: boolean } => {
    const mode = pick(["whole", "whole", "limited", "partial"] as const);
    const shown = [...db.values()].filter(() => mode !== "partial" || below(3) > 0);
    const skipped: Skipped[] = [];
    for (const t of shown)
      for (const [d, { kind, uid }] of t.defs)
        if (mode === "whole" || (mode === "limited" ? kind === "check" : below(2)))
          skipped.push({ code: kind, name: `${t.name}.${d}`, detail: uid, table: t.name });
    if (mode === "whole")
      for (const [name, detail] of routines) skipped.push({ code: "routine", name, detail });
    const model: Model = {
      ...emptyModel("m", "mysql"),
      tables: shown.map((t) => ({ name: t.name, columns: [{ name: t.id, type: "int" }] })),
    };
    return {
      ...{ model, skipped, isWhole: mode === "whole" },
      ...(mode === "partial" ? { partial: true } : {}),
      ...(mode === "limited" ? { unsure: ["trigger", "routine"] } : {}),
    };
  };
  const idOf = (m: Model, name: string | undefined) =>
    m.tables.find((t) => t.name === name)?.columns[0]?.name;
  /** 図のテーブルの、DB での名前 */
  const pairs = (m: Model) =>
    new Map(
      m.tables.flatMap((t): [string, string][] => {
        const now = db.get(idOf(m, t.name) ?? "")?.name;
        return now === undefined || now === t.name ? [] : [[t.name, now]];
      }),
    );
  const other = (seen: Seen) => ({
    ...seen,
    theirs: { kind: "database" as const, database: "mysql" as const },
  });

  const first = look();
  const s = new Session(emptyModel("m", "mysql"));
  /** 保存したとしたら書かれる一覧 */
  const list = (): readonly NotImportedItem[] =>
    (s.change ? applyChange(s.file, s.change) : s.file)?.notImported ?? [];
  const lists = new Map<Model, readonly NotImportedItem[]>();
  s.importSeen(first.model, first).save();
  const deleted = new Set<string>();
  const future: Model[] = [];

  const places = () => {
    const at = new Map<string, string | undefined>([...routines.values()].map((uid) => [uid, undefined]));
    for (const t of db.values()) for (const { uid } of t.defs.values()) at.set(uid, t.id);
    return at;
  };
  for (let step = 0; step < 16; step++) {
    const before = list();
    const m = s.present;
    let seen: Seen | undefined;
    let isImport = false;
    let isBack = false;
    const op = pick([
      "import",
      "adopt",
      "adopt",
      "fit",
      "rename",
      "delete",
      "undo",
      "redo",
      "redo",
      "save",
      "save",
      "db",
      "db",
      "db",
      "outside",
    ]);
    log.push(`${op} ${m.tables.map((t) => `${t.name}:${idOf(m, t.name)}`)}`);
    if (op === "import") {
      const found = look();
      [seen, isImport] = [found, true];
      s.importSeen(found.model, found);
      future.length = 0;
    } else if (op === "adopt") {
      seen = look();
      const theirs = pick(seen.model.tables);
      if (!theirs) continue;
      const mine = m.tables.find((t) => t.columns[0]?.name === theirs.columns[0]?.name);
      const owner = mine?.name ?? theirs.name;
      if (!mine && (m.tables.some((t) => t.name === owner) || deleted.has(owner))) continue;
      s.adopt(other(seen), [owner], pairs(m), mine ? undefined : { ...m, tables: [...m.tables, theirs] });
      future.length = 0;
    } else if (op === "fit") {
      if (s.present !== s.saved || !s.file) continue;
      seen = look();
      const { set } = fitTo(s.file, m, other(seen), pairs(m));
      const next = applyChange(s.file, { renamed: [], set }) as NotImported;
      s.write(...next.notImported);
    } else if (op === "rename") {
      const from = pick(m.tables)?.name;
      const to = free([...m.tables.map((t) => t.name), ...deleted]);
      if (from === undefined || to === undefined) continue;
      s.edit((now) => renameTable(now, from, to));
      future.length = 0;
    } else if (op === "delete") {
      const gone = pick(m.tables)?.name;
      if (gone === undefined || m.tables.length === 1) continue;
      deleted.add(gone);
      s.edit((now) => ({ ...now, tables: now.tables.filter((t) => t.name !== gone) }));
      future.length = 0;
    } else if (op === "undo") {
      if (s.past.length <= 2) continue;
      future.push(s.present);
      s.undo();
      isBack = true;
    } else if (op === "redo") {
      const next = future.pop();
      if (!next) continue;
      s.redo(next);
      isBack = true;
    } else if (op === "save") s.save();
    else if (op === "db") {
      const t = pick([...db.values()]);
      const what = below(6);
      if (what === 0 || !t) create();
      else if (what === 1) t.name = free(dbNames()) ?? t.name;
      else if (what === 2 && db.size > 1) db.delete(t.id);
      else if (what === 3) t.defs.delete(pick(DEFS) as string);
      else define(t, pick(DEFS) as string);
    } else if (s.file) {
      // ほかの人が、同じモデルの別のテーブルの分を足した
      const mine = pick(s.saved.tables);
      const uid = `u${++serial}`;
      const t = db.get(idOf(s.saved, mine?.name) ?? "");
      if (!mine || !t || deleted.has(mine.name)) continue;
      t.defs.set(uid, { kind: "check", uid });
      const name = `${t.name}.${uid}`;
      const more = {
        id: `note:check:${name}`,
        code: "check" as const,
        name,
        table: mine.name,
        details: [uid],
      };
      s.file = { ...s.file, notImported: [...s.file.notImported, more] };
    }
    count[op ?? ""] = (count[op ?? ""] ?? 0) + 1;

    const after = list();
    const now = s.present;
    const at = places();
    const left = new Set(after.map(uidOf));
    const names = new Set(now.tables.map((t) => t.name));
    /** 消えてよい理由 */
    const reason = (i: NotImportedItem): string | undefined => {
      const isHidden = seen?.partial || seen?.unsure?.includes(i.code);
      const same = after.find((a) => a.code === i.code && a.name === i.name);
      if (same && (same.table === i.table || (isImport && !names.has(i.table ?? ""))))
        return "中身が変わった";
      if (!at.has(uidOf(i)) && (isBack || (seen && !isHidden))) return "DB からなくなった";
      if (isImport && i.table !== undefined && !names.has(i.table) && !names.has(i.name.split(".")[0] ?? ""))
        return "取り込んだ図に、持ち主がない";
      if (isImport && i.table === undefined && !m.tables.some((t) => names.has(t.name))) return "別の DB";
      // 持ち主は名前でしか分からない。DB で改名されたあとの名前を、別のテーブルが使っているとき
      if (i.table !== undefined && at.get(uidOf(i)) !== idOf(seen ? now : m, i.table))
        return "名前の使い回し";
      return undefined;
    };
    const old = isBack ? (lists.get(now) ?? []) : before;
    for (const i of old) {
      if (left.has(uidOf(i))) continue;
      const why = reason(i);
      if (why === undefined)
        throw new Error(
          `理由なく消えた: seed ${seed} ${JSON.stringify(i)}\n${log.join("\n")}\n${JSON.stringify(after)}`,
        );
      count[why] = (count[why] ?? 0) + 1;
    }
    const isSound =
      new Set(after.map((i) => i.id)).size === after.length &&
      // すべて見えている取り込みのあとは、DB のとおり
      (!(isImport && (seen as ReturnType<typeof look>).isWhole) ||
        (left.size === at.size && [...at.keys()].every((uid) => left.has(uid))));
    if (!isSound)
      throw new Error(`一覧が DB と違う: seed ${seed}\n${log.join("\n")}\n${JSON.stringify(after)}`);
    lists.set(now, after);
  }
}

test("記録から消えるのは、DB からなくなったか、中身が変わったか、図を置き換えて持ち主がなくなったときだけ", () => {
  const count: Record<string, number> = {};
  for (let seed = 1; seed <= 1200; seed++) play(seed, count);
  // 偏りで、確かめたいことが起きていない、ということがないように
  for (const key of [
    "import",
    "adopt",
    "fit",
    "undo",
    "redo",
    "save",
    "outside",
    "DB からなくなった",
    "中身が変わった",
  ])
    expect(count[key], key).toBeGreaterThan(100);
});
