// DB をモデルに合わせる変更のうち、安全なものだけを選び、流したあとに残る違いを求める。
import { adopt } from "../compare/adopt.ts";
import { type Plan, planAll } from "../compare/choose.ts";
import type { Comparison, Difference, Note } from "../compare/diff.ts";
import { compareWith, judge, NO_RENAMES, type Other } from "../compare/evaluate.ts";
import { checkDesign } from "../dialects/index.ts";
import { type Model, relationKey, resolveType, type Table } from "../model.ts";
import type { Facts } from "./facts.ts";
import { type Held, Judge, type Verdict } from "./judge.ts";

export interface Omitted extends Held {
  difference: Difference;
}

export interface Alteration {
  mine: Model;
  now: Model;
  facts: Facts;
  schema: string;
  judge: Judge;
  /** SQL にする違い。op の remove は、モデルだけにあるもの(DB に足すもの) */
  included: Difference[];
  /** SQL にしない違い。流しても残る */
  omitted: Omitted[];
  /** 図にできないので、比べていないもの */
  notes: Note[];
}

/** DB に入ったときの形にする。型ドメインと配置は、DB には残らない */
const flattened = (m: Model): Model => ({
  ...m,
  domains: [],
  layout: {},
  tables: m.tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => ({ ...c, domain: undefined, type: resolveType(m, c) })),
  })),
});

/** now は、mine と同じ種類の DB から読んだもの */
export function planAlter(mine: Model, now: Other, facts: Facts): Alteration {
  const found = compareWith(mine, now, NO_RENAMES);
  const judging = new Judge(mine, now.model, facts, found.notes, candidatesOf(mine, now, found));
  const verdicts = new Map(found.differences.map((d) => [d.id, judging.judge(d)]));
  const differences = new Map(found.differences.map((d) => [d.id, d]));
  const hold = (id: string, held: Held) => verdicts.set(id, held);
  linkTypes(mine, now.model, differences, verdicts);

  // DB の側に取り入れる形で、一緒に要るものを調べる
  const reversed = planAll(flattened(now.model), asOther(mine, now), NO_RENAMES);
  let goal: Model;
  for (;;) {
    holdDependents(reversed, differences, verdicts);
    const chosen = new Set([...verdicts].filter(([, v]) => v === "safe").map(([id]) => id));
    goal = adopt(reversed, reversed.mine, chosen, (m) => m).model;
    const wrong = newErrors(reversed.mine, goal);
    if (wrong.length === 0) break;
    // 一部だけを変えると成り立たない設計は、関わるテーブルの変更をすべてやめる
    const touched = [...chosen].filter((id) => {
      const d = differences.get(id) as Difference;
      return wrong.some((t) => t === undefined || t === (d.table ?? d.name));
    });
    for (const id of touched.length > 0 ? touched : chosen)
      hold(id, { risk: "mayFail", reason: "ほかの変更と一緒でないと、成り立たない設計になります" });
  }

  const included = found.differences.filter((d) => verdicts.get(d.id) === "safe");
  // 足したカラムは最後に並ぶので、流したあとの順番は、モデルと違うことがある
  const after = compareWith(mine, { ...now, model: inDatabaseOrder(goal, now.model) }, NO_RENAMES);
  const omitted = after.differences.map((d): Omitted => {
    const known = verdicts.get(d.id);
    return { difference: d, ...(known === undefined || known === "safe" ? again(judging, d) : known) };
  });
  return {
    mine,
    now: now.model,
    facts,
    schema: now.theirs.schema ?? now.model.schema ?? "public",
    judge: judging,
    included,
    omitted,
    notes: found.notes,
  };
}

/** 流したあとに初めて出る違い */
function again(judging: Judge, d: Difference): Held {
  const verdict = judging.judge(d);
  return verdict === "safe"
    ? { risk: "unsure", reason: "この SQL を流したあとに、もう一度作ってください" }
    : verdict;
}

const asOther = (mine: Model, now: Other): Other => ({
  model: flattened(mine),
  skipped: [],
  theirs: { kind: "database", database: now.theirs.database },
});

/** 改名の候補になっている違いの id と、相手の名前 */
function candidatesOf(mine: Model, now: Other, found: Comparison): Map<string, string[]> {
  const { renameCandidates } = judge({
    mine,
    file: "",
    other: now,
    renames: NO_RENAMES,
    found,
    recorded: new Set(),
    matched: new Set(),
    reviewedFile: "",
    ignore: [],
  });
  const others = new Map<string, string[]>();
  const add = (d: Difference | undefined, name: string) => {
    if (d) others.set(d.id, [...(others.get(d.id) ?? []), name]);
  };
  for (const c of renameCandidates) {
    const find = (op: Difference["op"], name: string) =>
      found.differences.find(
        (d) => d.op === op && d.object === c.object && d.table === c.table && d.name === name,
      );
    add(find("remove", c.mine), c.theirs);
    add(find("add", c.theirs), c.mine);
  }
  return others;
}

/** 外部キーでつながるカラムの型は、両側を一緒に変える。片側だけを広げると、広げた値を参照できなくなる */
function linkTypes(
  mine: Model,
  now: Model,
  differences: ReadonlyMap<string, Difference>,
  verdicts: Map<string, Verdict>,
): void {
  const byColumn = new Map<string, Difference>();
  const key = (table: string, column: string) => JSON.stringify([table, column]);
  for (const d of differences.values())
    if (d.object === "column" && d.field === "type") byColumn.set(key(d.table as string, d.name), d);
  const pairs = [...mine.relations, ...now.relations].flatMap((r) =>
    r.child.columns.flatMap((c, i) => {
      const ends = [
        byColumn.get(key(r.child.table, c)),
        byColumn.get(key(r.parent.table, r.parent.columns[i] ?? "")),
      ];
      return ends[0] && ends[1] ? [ends as [Difference, Difference]] : [];
    }),
  );
  for (let changed = true; changed; ) {
    changed = false;
    for (const [a, b] of [...pairs, ...pairs.map(([x, y]) => [y, x] as const)]) {
      if (verdicts.get(a.id) === "safe" || verdicts.get(b.id) !== "safe") continue;
      verdicts.set(b.id, {
        risk: "mayFail",
        reason: `外部キーでつながる ${a.table}.${a.name} の型を、一緒に変えられません`,
        guide: true,
      });
      changed = true;
    }
  }
}

/** 一緒に要るものが安全でなければ、やめる */
function holdDependents(
  plan: Plan,
  differences: ReadonlyMap<string, Difference>,
  verdicts: Map<string, Verdict>,
): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, verdict] of verdicts) {
      if (verdict !== "safe") continue;
      const missing = plan.needs.get(id)?.find((n) => verdicts.get(n) !== "safe");
      const blocked = plan.blocked.get(id) ?? (plan.differences.has(id) ? undefined : { reason: "unlisted" });
      if (missing === undefined && blocked === undefined) continue;
      const d = missing === undefined ? undefined : differences.get(missing);
      const name = d && (d.table === undefined ? d.name : `${d.table}${d.name === "" ? "" : `.${d.name}`}`);
      verdicts.set(id, {
        risk: "mayFail",
        reason:
          name === undefined
            ? "ほかの定義が使っているので、これだけを変えると失敗します"
            : `先に要る ${name} の変更を、SQL に含めていません`,
      });
      changed = true;
    }
  }
}

/** 変える前にはなかった設計の誤りの、テーブル。どのテーブルか分からなければ undefined */
function newErrors(before: Model, after: Model): (string | undefined)[] {
  const errors = (m: Model) => checkDesign(m).filter((i) => i.severity === "error");
  const known = new Set(errors(before).map((i) => i.message));
  return errors(after)
    .filter((i) => !known.has(i.message))
    .map((i) => i.table ?? after.relations.find((r) => relationKey(r) === i.relation)?.child.table);
}

function inDatabaseOrder(goal: Model, now: Model): Model {
  const before = new Map(now.tables.map((t) => [t.name, t.columns.map((c) => c.name)]));
  const ordered = (t: Table): Table => {
    const names = before.get(t.name);
    if (!names) return t;
    const place = (name: string) => (names.includes(name) ? names.indexOf(name) : names.length);
    return { ...t, columns: t.columns.toSorted((a, b) => place(a.name) - place(b.name)) };
  };
  return { ...goal, tables: goal.tables.map(ordered) };
}
