// でたらめに作った DB に、改名と、案内された --include をでたらめに選んで流す。
// 選んだ違いは 0 になり、選ばなかった違い、データ、図にできない定義は、そのまま残る。失敗すれば、すべて元に戻る。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Difference, Renames } from "../../src/core/compare/diff.ts";
import { NO_RENAMES } from "../../src/core/compare/evaluate.ts";
import type { Pairing } from "../../src/core/compare/renames.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import * as edit from "../../src/core/edit.ts";
import { parseModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { scramble, withPlainViews, withSeeds } from "../adopt-samples.ts";
import { decorate, fill, narrowed, roughen, withoutTable } from "../alter-samples.ts";
import { checkDesign } from "../texts.ts";
import { applyChosen, offered, planFor } from "./alter-run.ts";
import { HOSTS, withDatabase } from "./server.ts";

const library = parseModel(
  readFileSync(new URL("../../examples/library.kasasagi.json", import.meta.url), "utf8"),
);
const COUNT = Number(process.env.ALTER_DB_TIMES ?? 20);
const FROM = Number(process.env.ALTER_SEED ?? 1);
const hasErrors = (m: Model) => checkDesign(m).some((i) => i.severity === "error");
type Rand = () => number;

/** 相手とモデルを逆にする */
const flipped = (pairings: readonly Pairing[]): Pairing[] => {
  const tables = new Map(pairings.filter((p) => p.object === "table").map((p) => [p.mine, p.theirs]));
  return pairings.map((p) => ({
    ...p,
    mine: p.theirs,
    theirs: p.mine,
    ...(p.table === undefined ? {} : { table: tables.get(p.table) ?? p.table }),
  }));
};

/** DB の側の、2 つのテーブルか 2 つのカラムの名前を入れ替える */
function swapped(base: Model, mine: Model, pairings: Pairing[], rand: Rand): [Model, Pairing[]] {
  const both = <T extends { name: string }>(list: T[], others: T[] | undefined) =>
    list.filter((x) => others?.some((o) => o.name === x.name)).map((x) => x.name);
  const free = (name: string) => !pairings.some((p) => p.mine === name || p.theirs === name);
  if (rand() < 0.5) {
    const read = (name: string) =>
      [...base.views, ...mine.views].some((v) => v.sql.join("\n").includes(name));
    const [a, b] = both(base.tables, mine.tables)
      .filter((n) => free(n) && !read(n))
      .sort(() => rand() - 0.5);
    if (a === undefined || b === undefined) return [base, pairings];
    const next = edit.renameTable(edit.renameTable(edit.renameTable(base, a, "swap"), b, a), "swap", b);
    return [
      next,
      [...pairings, { object: "table", mine: a, theirs: b }, { object: "table", mine: b, theirs: a }],
    ];
  }
  const t = base.tables.filter(
    (x) => free(x.name) && !base.views.some((v) => v.sql.join("\n").includes(x.name)),
  )[Math.floor(rand() * base.tables.length)];
  const [a, b] = t ? both(t.columns, mine.tables.find((x) => x.name === t.name)?.columns).filter(free) : [];
  if (!t || a === undefined || b === undefined) return [base, pairings];
  const rename = (m: Model, from: string, to: string) => edit.renameColumn(m, t.name, from, to);
  return [
    rename(rename(rename(base, a, "swap"), b, a), "swap", b),
    [
      ...pairings,
      { object: "column", table: t.name, mine: a, theirs: b },
      { object: "column", table: t.name, mine: b, theirs: a },
    ],
  ];
}

const kindOf = (d: Difference): string =>
  d.op === "remove"
    ? `add ${d.object}`
    : d.op === "add"
      ? `drop ${d.object}`
      : `${d.object}.${d.field ?? "all"}`;

test.each(HOSTS.map((host, i) => [host, FROM + i * COUNT] as const))(
  "改名と、案内した変更を混ぜても、選んだ違いだけが 0 になる: %s",
  { timeout: 3_600_000 },
  async (host, from) => {
    const kinds = new Map<string, number>();
    const add = (kind: string) => kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    await withSeeds(from, COUNT, async (rand) => {
      const s = scramble(withPlainViews(library), rand, Math.floor(rand() * 6), (m) =>
        hasErrors(m) ? undefined : m,
      );
      const [given, base, known] =
        rand() < 0.5 ? [s.mine, s.theirs, s.pairings] : [s.theirs, s.mine, flipped(s.pairings)];
      const mine = withoutTable(rand() < 0.5 ? narrowed(given, rand) : given, rand);
      const lacking = withoutTable(rand() < 0.5 ? narrowed(base, rand) : base, rand);
      const [old, pairings] = rand() < 0.5 ? swapped(lacking, mine, known, rand) : [lacking, known];
      if (hasErrors(old) || hasErrors(mine)) return;
      await withDatabase(host, async (db, name) => {
        const create = (m: Model) =>
          db.query(generateDdl(m)).then(
            () => true,
            () => db.query("rollback").then(() => false),
          );
        // 元のテーブルがないビューは作れない。型に合わないデフォルトがあれば、見本にしない
        if (!(await create(old)) && !(await create({ ...old, views: [] }))) return;
        await fill(db, old);
        await roughen(db, old, rand);
        await decorate(db, old, rand);

        let renames = usable(
          pairings.filter(() => rand() < 0.85),
          mine,
          old,
        );
        let first = await planFor(mine, host, name, "public", { renames, include: new Set() });
        if (first.problems.length > 0) {
          add("改名できない");
          renames = NO_RENAMES;
          first = await planFor(mine, host, name, "public", { renames, include: new Set() });
        }
        const include = new Set(offered(first).flatMap((ids) => (rand() < 0.6 ? ids : [])));
        // 組み合わせで初めて要るものは、案内に出る。そのとおりに足せば通る
        for (let i = 0; i < 5; i++) {
          const { problems } = await planFor(mine, host, name, "public", { renames, include });
          for (const p of problems) for (const id of p.needs) include.add(id);
          if (!problems.some((p) => p.needs.length > 0)) break;
        }
        let ran = await applyChosen(mine, db, host, name, { renames, include });
        if (ran.error !== undefined) {
          add("失敗して元に戻る");
          // 0 件でなかったものを外せば、成功する
          const risky = new Set(
            [...ran.counts].filter(([, n]) => n.length === 0 || n.some((x) => x > 0)).map(([id]) => id),
          );
          const kept = offered(ran.plan).concat(
            [...include].map((id) => first.omitted.find((o) => o.difference.id === id)?.include ?? [id]),
          );
          const rest = new Set(kept.filter((ids) => !ids.some((id) => risky.has(id))).flat());
          for (const id of rest) if (!include.has(id)) rest.delete(id);
          ran = await applyChosen(mine, db, host, name, { renames, include: rest });
        }
        expect(ran.error, ran.sql).toBeUndefined();
        for (const d of ran.plan.included) add(kindOf(d));
        if (ran.plan.reattached.length > 0) add("付け直し");
        if (/kasasagi_tmp/.test(ran.sql)) add("入れ替え");
      });
    });
    if (process.env.ALTER_SHOW) console.log(host, [...kinds].map(([k, n]) => `${k}: ${n}`).join(", "));
    if (COUNT < 20) return;
    for (const kind of [
      "失敗して元に戻る",
      "入れ替え",
      "table.name",
      "column.name",
      "drop column",
      "drop table",
    ])
      expect([...kinds.keys()]).toContain(kind);
  },
);

/** コマンドと同じ決まりで、使える組だけにする。入れ替えも受け付ける */
function usable(pairings: readonly Pairing[], mine: Model, old: Model): Renames {
  const pick = (own: Pairing[], left: ReadonlySet<string>, right: ReadonlySet<string>) => {
    let map = new Map<string, string>();
    for (const p of own)
      if (
        left.has(p.mine) &&
        right.has(p.theirs) &&
        !map.has(p.mine) &&
        ![...map.values()].includes(p.theirs)
      )
        map.set(p.mine, p.theirs);
    for (let size = -1; size !== map.size; ) {
      size = map.size;
      // 相手にもある名前は、それも改名するのでなければ使えない
      const targets = new Set(map.values());
      map = new Map([...map].filter(([a]) => !right.has(a) || targets.has(a)));
    }
    return map;
  };
  const names = (items: readonly { name: string }[] | undefined) => new Set((items ?? []).map((x) => x.name));
  const tables = pick(
    pairings.filter((p) => p.object === "table"),
    names(mine.tables),
    names(old.tables),
  );
  const columns = new Map<string, Map<string, string>>();
  for (const t of mine.tables) {
    const other = old.tables.find((x) => x.name === (tables.get(t.name) ?? t.name));
    const own = pairings.filter((p) => p.object === "column" && p.table === t.name);
    const map = pick(own, names(t.columns), names(other?.columns));
    if (map.size > 0) columns.set(t.name, map);
  }
  return { tables, columns };
}
