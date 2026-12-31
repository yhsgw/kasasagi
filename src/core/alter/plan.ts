// DB をモデルに合わせる変更のうち、安全なものだけを選び、流したあとに残る違いを求める。
import { type Message, message, type Text } from "../../i18n/message.ts";
import { adopt } from "../compare/adopt.ts";
import { type Plan, planAll } from "../compare/choose.ts";
import { type Comparison, type Difference, idFor, type Note, type Renames } from "../compare/diff.ts";
import { compareWith, judge, NO_RENAMES, type Other } from "../compare/evaluate.ts";
import type { RenameCandidate } from "../compare/renames.ts";
import { findIssues } from "../dialects/index.ts";
import { defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import { isSerial } from "../dialects/postgresql/types.ts";
import type { FoundIssue } from "../issue.ts";
import { type Model, type Relation, relationKey, resolveType, type Table } from "../model.ts";
import type { Facts } from "./facts.ts";
import { canInclude, type Held, Judge, namesIn, type Verdict } from "./judge.ts";
import { canRefer, dropsKey, Lookup, needsOf } from "./needs.ts";
import { applyRenames, type Renamed } from "./renames.ts";
import { sequenceName } from "./sequences.ts";

export interface Omitted extends Held {
  difference: Difference;
  /** SQL にするために、指定する id。自分のものも含む。できないものなら省く */
  include?: string[];
}

export interface Alteration {
  mine: Model;
  /** 流す前の DB。改名する前の名前のもの */
  before: Model;
  /** 改名したあとの DB。ほかの変更は、この名前で書く */
  now: Model;
  /** SQL を流したあとの DB */
  goal: Model;
  facts: Facts;
  schema: string;
  judge: Judge;
  renamed: Renamed;
  /** SQL にする違い。op の remove は、モデルだけにあるもの(DB に足すもの) */
  included: Difference[];
  /** 含めた変更の、もとの分類 */
  verdicts: ReadonlyMap<string, Verdict>;
  /** SQL にしない違い。流しても残る */
  omitted: Omitted[];
  /** ほかの変更のために、いったん外して付け直す外部キー */
  reattached: Relation[];
  /** 改名かもしれない組 */
  candidates: Candidate[];
  problems: Problem[];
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

/** 決めた改名と、「安全」でなくても SQL にするものの id */
export interface Choices {
  renames: Renames;
  include: ReadonlySet<string>;
}
export const NOTHING_CHOSEN: Choices = { renames: NO_RENAMES, include: new Set() };

/** 指定したのに SQL にできないもの。1 つでもあれば、SQL を使ってはならない */
export interface Problem {
  id: string;
  reason: Text;
  /** これも一緒に指定すれば、SQL にできる */
  needs: string[];
}

/** now は、mine と同じ種類の DB から読んだもの */
export function planAlter(
  mine: Model,
  before: Other,
  known: Facts,
  { renames, include }: Choices = NOTHING_CHOSEN,
): Alteration {
  const renamed = applyRenames(mine, before.model, known, renames);
  const { facts } = renamed;
  const now: Other = { ...before, model: renamed.now };
  const found = compareWith(mine, now, NO_RENAMES);
  const lookup = new Lookup(found.differences, now.model, facts);
  const { differences } = lookup;
  // 別のものとして指定したものは、もう改名の候補ではない
  const candidates = candidatesOf(mine, now, found).filter((c) => !c.ids.some((id) => include.has(id)));
  const judging = new Judge(mine, now.model, facts, found.notes, othersIn(candidates), lookup, {
    table: renamed.oldTable,
    column: renamed.oldColumn,
  });
  const verdicts = new Map(found.differences.map((d) => [d.id, judging.judge(d)]));
  const own = new Map(verdicts);
  /** 改名の候補も、別のものと決めたときの分類 */
  const apart = new Map(
    found.differences.map((d) => {
      const v = own.get(d.id) as Verdict;
      return [d.id, v !== "safe" && v.risk === "rename" ? judging.judge(d, true) : v] as const;
    }),
  );
  const serial = clashingSerials(mine, now.model, found.differences, facts);
  for (const d of found.differences)
    if (d.op === "remove" && serial.has(d.id) && verdicts.get(d.id) === "safe")
      verdicts.set(d.id, { risk: "cannot", reason: serial.get(d.id) as Message });

  // DB の側に取り入れる形で、一緒に要るものを調べる
  const reversed = planAll(flattened(now.model), asOther(mine, now), NO_RENAMES, false);
  // 何も指定しないときは、付けられないデフォルトがあれば、下の設計の検査で、そのテーブルの変更をすべてやめる
  const isPicking = include.size > 0 || renamed.differences.length > 0;
  const asksForDefault = (d: Difference) => isPicking || own.get(d.id) !== "safe";
  const needs = needsOf(
    lookup,
    reversed,
    mine,
    now.model,
    facts,
    (d) => judging.takes(d),
    include,
    asksForDefault,
  );
  const reversedId = (id: string) => {
    const d = differences.get(id) as Difference;
    return d.op === "rename" ? idFor({ ...d, name: String(d.theirs) }) : id;
  };
  const isOpen = (id: string) => {
    const v = verdicts.get(id);
    return v !== undefined && (v === "safe" || (include.has(id) && canInclude(v)));
  };
  const chosen = new Set([...verdicts.keys()].filter(isOpen));
  const drop = (id: string, held: Held) => {
    chosen.delete(id);
    verdicts.set(id, held);
  };
  linkTypes(mine, now.model, differences, chosen, include, drop);
  let goal: Model;
  for (;;) {
    holdDependents(reversed, reversedId, needs, differences, chosen, drop);
    goal = adopt(reversed, reversed.mine, new Set([...chosen].map(reversedId)), (m) => m).model;
    const wrong = newErrors(reversed.mine, goal);
    if (wrong.length === 0) break;
    // 一部だけを変えると成り立たない設計は、関わるテーブルの変更をすべてやめる
    const touched = [...chosen].filter((id) => {
      const d = differences.get(id) as Difference;
      return wrong.some((t) => t === undefined || t === (d.table ?? d.name));
    });
    for (const id of touched.length > 0 ? touched : [...chosen])
      drop(id, {
        risk: "mayFail",
        reason: message("hold.together"),
        closed: true,
      });
  }

  const together = (id: string) => includesFor(id, needs, own, apart);
  const problems = [
    ...renamed.problems.map((p): Problem => ({ ...p, needs: [] })),
    ...[...include].flatMap((id): Problem[] => {
      if (chosen.has(id) || renamed.differences.some((d) => d.id === id)) return [];
      const verdict = verdicts.get(id);
      if (verdict === undefined) {
        const reason = found.notes.some((n) => n.id === id)
          ? message("hold.notDrawn")
          : message(renamed.differences.length > 0 ? "hold.unknownIdRenamed" : "hold.unknownId");
        return [{ id, reason, needs: [] }];
      }
      const judged = own.get(id) as Verdict;
      if (judged !== "safe" && !canInclude(judged)) return [{ id, reason: judged.reason, needs: [] }];
      const all = together(id);
      const missing = all?.filter((n) => !include.has(n)) ?? [];
      if (missing.length > 0) return [{ id, reason: message("hold.missingChoices"), needs: missing }];
      return [{ id, reason: (verdict as Held).reason, needs: [] }];
    }),
  ];
  const reattached = reattachedIn(now.model, goal, differences, chosen, facts, judging);
  for (const { cause, reason } of reattached.problems)
    if (!problems.some((p) => p.id === cause)) problems.push({ id: cause, reason, needs: [] });

  const included = [...renamed.differences, ...found.differences.filter((d) => chosen.has(d.id))];
  // 足したカラムは最後に並ぶので、流したあとの順番は、モデルと違うことがある
  const after = compareWith(mine, { ...now, model: inDatabaseOrder(goal, now.model) }, NO_RENAMES);
  const omitted = after.differences.map((d): Omitted => {
    const verdict = chosen.has(d.id) ? undefined : verdicts.get(d.id);
    const h = verdict === undefined || verdict === "safe" ? again(judging, d) : verdict;
    const all = chosen.has(d.id) ? undefined : together(d.id);
    return {
      difference: d,
      ...h,
      ...(all !== undefined && all.length > 0 && !h.closed ? { include: all } : {}),
    };
  });
  return {
    mine,
    before: before.model,
    now: now.model,
    goal,
    facts,
    schema: now.theirs.schema ?? now.model.schema ?? "public",
    judge: judging,
    renamed,
    included,
    verdicts: new Map([...own].filter(([id]) => chosen.has(id))),
    omitted,
    reattached: reattached.relations,
    candidates,
    problems,
    notes: found.notes,
  };
}

/** その違いを SQL にするために、指定の要る id のすべて。SQL にできないものが要るなら undefined */
function includesFor(
  id: string,
  needs: ReadonlyMap<string, readonly string[]>,
  own: ReadonlyMap<string, Verdict>,
  apart: ReadonlyMap<string, Verdict>,
): string[] | undefined {
  const seen = new Set([id]);
  for (const x of seen) for (const n of needs.get(x) ?? []) seen.add(n);
  const wanted: string[] = [];
  for (const x of seen) {
    const verdict = apart.get(x);
    if (verdict === undefined || (verdict !== "safe" && !canInclude(verdict))) return undefined;
    if (own.get(x) !== "safe") wanted.push(x);
  }
  return wanted;
}

/** 流したあとに初めて出る違い */
function again(judging: Judge, d: Difference): Held {
  const verdict = judging.judge(d);
  return verdict === "safe" ? { risk: "unsure", reason: message("hold.again") } : verdict;
}

const asOther = (mine: Model, now: Other): Other => ({
  model: flattened(mine),
  skipped: [],
  theirs: { kind: "database", database: now.theirs.database },
});

export interface Candidate extends RenameCandidate {
  /** 足す側と消す側の違いの id */
  ids: string[];
}

function candidatesOf(mine: Model, now: Other, found: Comparison): Candidate[] {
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
  return renameCandidates.flatMap((c) => {
    const find = (op: Difference["op"], name: string) =>
      found.differences.find(
        (d) => d.op === op && d.object === c.object && d.table === c.table && d.name === name,
      );
    const ids = [find("remove", c.mine), find("add", c.theirs)].map((d) => d?.id ?? "");
    // ビューの組には、テーブルの違いがない
    return ids.includes("") ? [] : [{ ...c, ids }];
  });
}
/** 改名の候補になっている違いの id と、相手の名前 */
function othersIn(candidates: readonly Candidate[]): Map<string, string[]> {
  const others = new Map<string, string[]>();
  const add = (id: string | undefined, name: string) => {
    if (id) others.set(id, [...(others.get(id) ?? []), name]);
  };
  for (const c of candidates) {
    add(c.ids[0], c.theirs);
    add(c.ids[1], c.mine);
  }
  return others;
}

/**
 * serial の採番の名前は PostgreSQL が決める。一緒に作るものが同じ名前なら、採番が先に名前を取って失敗する。
 * IDENTITY は、SQL に別の名前を書けるので、ここには出さない
 */
function clashingSerials(
  mine: Model,
  now: Model,
  differences: readonly Difference[],
  facts: Facts,
): ReadonlyMap<string, Message> {
  const made = new Set(
    differences.flatMap((d) => {
      if (d.op !== "remove") return [];
      if (d.object === "table") return namesIn(d.mine as Table);
      if (d.object === "unique" || d.object === "index") return [d.name];
      const key = d.object === "primaryKey" ? mine.tables.find((t) => t.name === d.table) : undefined;
      return key ? [key.primaryKey?.name ?? defaultPrimaryKeyName(key.name)] : [];
    }),
  );
  const found = new Map<string, Message>();
  const existing = new Set(now.tables.map((t) => t.name));
  for (const d of differences) {
    if (d.op !== "remove" || (d.object !== "table" && d.object !== "column")) continue;
    const table = mine.tables.find((t) => t.name === (d.table ?? d.name)) as Table;
    if (d.object === "column" && !existing.has(table.name)) continue;
    for (const c of d.object === "table" ? table.columns : table.columns.filter((x) => x.name === d.name)) {
      if (!isSerial(resolveType(mine, c))) continue;
      const name = sequenceName(table.name, c.name, (n) => facts.names.has(n));
      if (made.has(name)) found.set(d.id, message("hold.sequenceName", { column: c.name, name }));
    }
  }
  return found;
}

/** キーか型を変えるために、いったん外して付け直す外部キー */
function reattachedIn(
  now: Model,
  goal: Model,
  differences: ReadonlyMap<string, Difference>,
  chosen: ReadonlySet<string>,
  facts: Facts,
  judging: Judge,
): { relations: Relation[]; problems: { cause: string; reason: Message }[] } {
  const relations: Relation[] = [];
  const problems: { cause: string; reason: Message }[] = [];
  const picked = [...chosen].map((id) => differences.get(id) as Difference);
  const gone = new Set(
    picked
      .filter(
        (d) => d.object === "relation" && (d.op === "add" || (d.op === "change" && d.field === undefined)),
      )
      .map((d) => JSON.stringify([d.table, d.name])),
  );
  const keys = new Map(
    picked.filter(dropsKey).map((d) => {
      const t = now.tables.find((x) => x.name === d.table) as Table;
      const name = d.object === "primaryKey" ? (t.primaryKey?.name ?? defaultPrimaryKeyName(t.name)) : d.name;
      return [JSON.stringify([d.table, name]), d.id] as const;
    }),
  );
  const types = new Map(
    picked
      .filter((d) => d.object === "column" && d.field === "type")
      .map((d) => [JSON.stringify([d.table, d.name]), d] as const),
  );
  const left = new Set(goal.tables.map((t) => t.name));
  for (const r of now.relations) {
    if (gone.has(relationKey(r)) || !left.has(r.child.table) || !left.has(r.parent.table)) continue;
    const key = facts.references.find((x) => x.child === r.child.table && x.name === r.name)?.key ?? "";
    let cause = keys.get(JSON.stringify([r.parent.table, key]));
    r.parent.columns.forEach((c, i) => {
      const [a, b] = [
        types.get(JSON.stringify([r.parent.table, c])),
        types.get(JSON.stringify([r.child.table, r.child.columns[i]])),
      ];
      const typeOf = (
        table: string,
        column: string | undefined,
        d: Difference | undefined,
      ): [string, string] => {
        const old = now.tables.find((t) => t.name === table)?.columns.find((x) => x.name === column);
        const type = old ? resolveType(now, old) : "";
        return [type, d ? String(d.mine) : type];
      };
      const [parent, child] = [typeOf(r.parent.table, c, a), typeOf(r.child.table, r.child.columns[i], b)];
      if (!a && !b) return;
      // 1 列ずつ変えるので、途中で合わない組になるなら、外しておく
      const steps = [
        [parent[1], child[0]],
        [parent[0], child[1]],
        [parent[1], child[1]],
      ] as const;
      if (steps.some(([p, q]) => !canRefer(p, q))) cause ??= (a ?? b)?.id;
    });
    if (cause === undefined) continue;
    const options = judging.optionsOf(r.child.table, r.name);
    if (options.length > 0)
      problems.push({
        cause,
        reason: message("hold.reattachOptions", { name: `${r.child.table}.${r.name}`, options }),
      });
    relations.push(r);
  }
  return { relations, problems };
}

/** 外部キーでつながるカラムの型は、両側を一緒に変える。片側だけを広げると、広げた値を参照できなくなる */
function linkTypes(
  mine: Model,
  now: Model,
  differences: ReadonlyMap<string, Difference>,
  chosen: ReadonlySet<string>,
  include: ReadonlySet<string>,
  drop: (id: string, held: Held) => void,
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
      // 片側だけと指定したなら、そのとおりにする
      if (chosen.has(a.id) || !chosen.has(b.id) || include.has(b.id)) continue;
      drop(b.id, {
        risk: "mayFail",
        reason: message("hold.linkedType", { column: `${a.table}.${a.name}` }),
        guide: true,
      });
      changed = true;
    }
  }
}

/** 一緒に要るものを選んでいなければ、やめる */
function holdDependents(
  reversed: Plan,
  reversedId: (id: string) => string,
  needs: ReadonlyMap<string, readonly string[]>,
  differences: ReadonlyMap<string, Difference>,
  chosen: ReadonlySet<string>,
  drop: (id: string, held: Held) => void,
): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of [...chosen]) {
      const missing = needs.get(id)?.find((n) => !chosen.has(n));
      const other = reversedId(id);
      const isBlocked = reversed.blocked.has(other) || !reversed.differences.has(other);
      if (missing === undefined && !isBlocked) continue;
      const d = missing === undefined ? undefined : differences.get(missing);
      const name = d && (d.table === undefined ? d.name : `${d.table}${d.name === "" ? "" : `.${d.name}`}`);
      drop(id, {
        risk: "mayFail",
        ...(name === undefined
          ? { reason: message("hold.inUse"), closed: true as const }
          : { reason: message("hold.needsFirst", { name }) }),
      });
      changed = true;
    }
  }
}

/** 同じ場所の同じ誤りなら、同じ文字列になる */
export const identityOf = ({ path, id }: FoundIssue): string => JSON.stringify([path, id]);

/** 変える前にはなかった設計の誤りの、テーブル。どのテーブルか分からなければ undefined */
function newErrors(before: Model, after: Model): (string | undefined)[] {
  const errors = (m: Model) => findIssues(m).filter((i) => i.severity === "error");
  const known = new Set(errors(before).map(identityOf));
  return errors(after)
    .filter((i) => !known.has(identityOf(i)))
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
