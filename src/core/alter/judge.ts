// 違いを 1 つずつ調べ、DB を変える SQL にしてよいかを決める。
// 「安全」は、今のデータに関係なく成功し、値も、図にできない定義も変えないもの。確かめられなければ、安全にしない。
import { type Message, message, sentences, type Text } from "../../i18n/message.ts";
import type { Difference, Note } from "../compare/diff.ts";
import { idName, impliedRequired } from "../compare/diff.ts";
import { fieldLabel, objectLabel } from "../compare/report.ts";
import { comparedType } from "../compare/types.ts";
import { detailText, NOTE_NAMES } from "../dialects/note-text.ts";
import { byteLength, defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import {
  comparable,
  isBuiltin,
  isSerial,
  isWiderNumber,
  referenceType,
} from "../dialects/postgresql/types.ts";
import { type Column, type Index, type Model, type Relation, resolveType, type Table } from "../model.ts";
import { castPath, lossOf } from "./convert.ts";
import type { Facts, Fallout, Use } from "./facts.ts";
import { dropsKey, keysOf, type Lookup, matches } from "./needs.ts";
import {
  constraintSlot,
  linkedReason,
  longName,
  MAX_NAME,
  nameTaken,
  relationSlot,
  SYSTEM_COLUMNS,
  systemName,
} from "./renames.ts";
import { isConstant, isKnownCall, isSorted, keySize, MAX_KEY, widening } from "./values.ts";

/**
 * mayFail は今のデータによって失敗するか、既存の行に意図しない値が入るもの、loses は戻せなくなるもの、
 * cannot は確かな SQL を書けないもの、rename は改名の候補、unsure は同じとも違うとも言い切れないもの、
 * outside は対象にしていないもの
 */
export type Risk = "mayFail" | "loses" | "cannot" | "rename" | "unsure" | "outside";

export interface Held {
  risk: Risk;
  reason: Text;
  /** 止めずに変える手順の文書が役に立つもの */
  guide?: true;
  /** 失敗すると分かっているので、指定しても SQL にしないもの */
  closed?: true;
  /** 言い切れない違いでも、モデルのとおりにすれば必ず合うもの */
  open?: true;
}
export type Verdict = "safe" | Held;

const sortedNames = (names: readonly string[]): string => [...names].sort().join("\n");
const held = (risk: Risk, reason: Text): Held => ({ risk, reason });
const guided = (risk: Risk, reason: Text): Held => ({ risk, reason, guide: true });

/** 指定すれば、SQL にできるもの */
export const canInclude = (h: Held): boolean =>
  h.closed !== true && (h.open === true || h.risk === "mayFail" || h.risk === "loses");

/** 変更の影響を受けるもの。unique は、ユニーク制約 */
type Kind = Fallout["kind"] | "primaryKey" | "unique";
export const KIND_NAMES: Record<Kind, Message> = {
  view: NOTE_NAMES.view,
  rule: NOTE_NAMES.rule,
  trigger: NOTE_NAMES.trigger,
  policy: NOTE_NAMES.policy,
  check: NOTE_NAMES.check,
  exclusion: NOTE_NAMES.exclusion,
  foreignKey: NOTE_NAMES.foreignKey,
  index: NOTE_NAMES.index,
  statistics: NOTE_NAMES.statistics,
  table: NOTE_NAMES.table,
  sequence: NOTE_NAMES.sequence,
  default: NOTE_NAMES.default,
  primaryKey: NOTE_NAMES.primaryKey,
  unique: message("use.unique"),
  generatedColumn: message("use.generatedColumn"),
  function: message("use.function"),
  publication: message("use.publication"),
  otherDefinition: message("use.otherDefinition"),
};
export type Named = { kind: Kind; name: string } & Partial<Pick<Fallout, "table" | "owner">>;
/** ほかのテーブルのものなら、テーブルの名前も書く */
const namedPath = (u: Named): string =>
  [...(u.owner !== undefined && u.owner !== u.table ? [u.owner] : []), u.name].map(idName).join(".");
/** 同じものは 1 つにまとめる。同じかどうかは、文ではなく、種類と名前で決める */
export function listUses(uses: readonly Named[]): Message[] {
  const found = new Map<string, Message>();
  for (const u of uses) {
    const kind = KIND_NAMES[u.kind];
    const name = u.name === "" ? "" : namedPath(u);
    found.set(JSON.stringify([u.kind, name]), name === "" ? kind : message("use.named", { kind, name }));
  }
  return [...found.values()];
}

export class Judge {
  private readonly mine: Model;
  private readonly now: Model;
  private readonly facts: Facts;
  private readonly notes: readonly Note[];
  /** 改名の候補になっている、テーブルかカラムの違いの id と、相手の名前 */
  private readonly candidates: ReadonlyMap<string, readonly string[]>;
  /** DB にある型の、比べるときの形と、DB での書き方 */
  private readonly types: ReadonlyMap<string, string>;
  private readonly tables: ReadonlyMap<string, Table>;
  private readonly wanted: ReadonlyMap<string, Table>;
  private readonly falloutOf: ReadonlyMap<string, readonly Fallout[]>;
  private readonly lookup: Lookup;
  private readonly old: OldNames;

  constructor(
    mine: Model,
    now: Model,
    facts: Facts,
    notes: readonly Note[],
    candidates: ReadonlyMap<string, readonly string[]>,
    lookup: Lookup,
    old: OldNames,
  ) {
    this.mine = mine;
    this.now = now;
    this.facts = facts;
    this.notes = notes;
    this.candidates = candidates;
    this.lookup = lookup;
    this.old = old;
    this.falloutOf = Map.groupBy(facts.fallout, (f) => f.table);
    this.tables = new Map(now.tables.map((t) => [t.name, t]));
    this.wanted = new Map(mine.tables.map((t) => [t.name, t]));
    this.types = new Map(
      now.tables.flatMap((t) =>
        t.columns.map((c) => [this.compared(resolveType(now, c)), resolveType(now, c)] as const),
      ),
    );
  }

  private compared(type: string): string {
    return comparedType("postgresql", type, [this.now.schema ?? "public"]);
  }

  /** 新しいカラムに書く型。組み込みでない型は、DB で使っているものだけを、DB での書き方で使う */
  typeText(type: string): string | undefined {
    return isBuiltin(type) ? type : this.types.get(this.compared(type));
  }

  /** apart は、改名の候補でも、別のものと決めたときの分類 */
  judge(d: Difference, apart = false): Verdict {
    if (d.hidden) return held("unsure", message("difference.hidden"));
    if (d.certainty === "unreadable")
      return held(
        "unsure",
        d.because
          ? message("hold.unreadableBecause", { kind: NOTE_NAMES[d.because.code] })
          : message("hold.unreadable"),
      );
    if (d.certainty === "review")
      return {
        ...held("unsure", d.likelySame ? message("difference.likelySame") : message("hold.unsure")),
        ...(this.resetsWithType(d) ? { open: true as const } : {}),
      };
    const others = this.candidates.get(d.id);
    if (others && !apart) return this.maybeRenamed(d, others);
    if (d.group === "description") return held("outside", message("hold.description"));
    if (d.group === "order") return held("outside", message("hold.order"));
    if (d.object === "view" || this.isView(d.table)) return held("cannot", message("hold.view"));
    const linked = this.facts.linked.get(d.table ?? d.name);
    if (linked !== undefined && !(d.object === "table" && d.op === "remove"))
      return held("cannot", linkedReason(linked));
    if (d.field === "name") return this.renamed(d);
    switch (d.object) {
      case "table":
        return d.op === "remove" ? this.newTable(d.mine as Table) : this.lostTable(d);
      case "column":
        return this.column(d);
      case "primaryKey":
        if (d.op === "add") return this.lostKey(d, held("loses", message("hold.losesPrimaryKey")));
        return this.newKey(d, guided("mayFail", message("hold.keyValues")));
      case "unique":
        if (d.op === "add") return this.lostKey(d, held("loses", message("hold.losesUnique")));
        return this.newKey(d, guided("mayFail", message("hold.duplicates")));
      case "index":
        return this.index(d);
      case "relation":
        if (d.op === "add") return held("loses", message("hold.losesForeignKey"));
        if (d.op === "remove" && !this.tables.has(d.table as string))
          return this.newRelation(d.mine as Relation);
        return (
          this.referProblem(d.mine as Relation) ??
          this.withOptions(d, guided("mayFail", message("hold.orphans")))
        );
      default:
        return held("cannot", message("hold.noSql"));
    }
  }

  private isView(name: string | undefined): boolean {
    return name !== undefined && [...this.mine.views, ...this.now.views].some((v) => v.name === name);
  }

  private maybeRenamed(d: Difference, others: readonly string[]): Held {
    const names = others.map(idName);
    return held("rename", message(d.op === "add" ? "hold.onlyInModel" : "hold.onlyInDatabase", { names }));
  }

  /** カラムを使うもの。どのカラムを使うか分からないものも含む */
  usesOf(table: string, column?: string): Use[] {
    return this.facts.uses.filter(
      (u) => u.table === table && (column === undefined || u.column === undefined || u.column === column),
    );
  }
  /** 取り込みの知らせは、改名する前の名前で書かれている */
  hasNote(code: Note["code"], table: string, column: string): boolean {
    const name = `${this.old.table(table)}.${this.old.column(table, column)}`;
    return this.notes.some((n) => n.code === code && n.name === name);
  }
  /** 制約かインデックスの、図にできない指定 */
  optionsOf(table: string, name: string): Text[] {
    const at = `${this.old.table(table)}.${name}`;
    return this.notes
      .filter(
        (n) =>
          (n.code === "constraintOption" && n.name === at) || (n.code === "indexOption" && n.name === name),
      )
      .flatMap((n) => n.details.map(detailText));
  }
  /** 外して付け直すと、図にできない指定が消える */
  private withOptions(d: Difference, h: Held): Held {
    if (d.op !== "change") return h;
    const key =
      d.object === "primaryKey"
        ? (this.tables.get(d.table as string)?.primaryKey?.name ?? defaultPrimaryKeyName(d.table as string))
        : d.name;
    const options = this.optionsOf(d.table as string, key);
    return options.length === 0
      ? h
      : { ...h, reason: sentences(h.reason, message("hold.optionsLost", { options })) };
  }

  /** 消したときに影響を受けるもの。blocks は、ほかの変更でなくせないものだけ */
  private falloutFor(d: Difference): { goes: Fallout[]; blocks: Fallout[] } {
    const table = d.table ?? d.name;
    const found = (this.falloutOf.get(table) ?? []).filter((f) => matches(f, d, this.tables.get(table)));
    return {
      goes: found.filter((f) => f.fate === "goes"),
      blocks: found.filter((f) => f.fate === "blocks" && this.lookup.releasing(f) === undefined),
    };
  }
  private losing(d: Difference, reason: Message): Held {
    const table = d.table ?? d.name;
    const { goes, blocks } = this.falloutFor(d);
    const items = listUses(goes);
    const isGranted = this.facts.privileges.some(
      (p) => p.table === table && (d.object === "table" || p.column === d.name),
    );
    if (isGranted) items.push(message("use.privileges"));
    // トリガーの関数の本文は調べられない。使っていれば、消したあとの書き込みが失敗する
    const triggers =
      d.object === "column"
        ? this.usesOf(table, d.name).filter((u) => u.kind === "trigger" && u.column === undefined)
        : [];
    const reasons = [
      ...(items.length > 0 ? [message("hold.alsoDropped", { items })] : []),
      ...(triggers.length > 0 ? [message("hold.triggerColumn", { triggers: listUses(triggers) })] : []),
    ];
    if (blocks.length === 0) return held("loses", sentences(reason, ...reasons));
    return {
      ...held("loses", sentences(reason, ...reasons, message("hold.blocked", { uses: listUses(blocks) }))),
      closed: true,
    };
  }
  private lostKey(d: Difference, h: Held): Held {
    // 外部キーは、代わりのキーがあるかを別に調べる
    const blocks = this.falloutFor(d).blocks.filter((f) => f.kind !== "foreignKey" || f.owner === undefined);
    if (blocks.length === 0) return h;
    return {
      ...h,
      reason: sentences(h.reason, message("hold.blocked", { uses: listUses(blocks) })),
      closed: true,
    };
  }

  // ---- 名前と型 ----

  /** その違いで新しく使う名前 */
  takes(d: Difference): string[] {
    const table = d.table ?? d.name;
    const constraint = (name: string) => [relationSlot(name), constraintSlot(table, name)];
    if (d.object === "table") {
      if (d.op !== "remove") return [];
      return namesIn(d.mine as Table).map(relationSlot);
    }
    if (d.op === "add" || !["primaryKey", "unique", "index", "relation"].includes(d.object)) return [];
    if (d.op === "change" && d.field === undefined && d.object !== "primaryKey") return [];
    if (d.object === "relation")
      return d.field === undefined || d.op === "rename" ? [constraintSlot(table, d.name)] : [];
    if (d.object === "index") return [relationSlot(d.name)];
    if (d.object === "unique") return constraint(d.name);
    return constraint(this.primaryKeyName(table));
  }
  /** モデルの主キーの名前 */
  private primaryKeyName(table: string): string {
    return this.wanted.get(table)?.primaryKey?.name ?? defaultPrimaryKeyName(table);
  }
  /** 名前が、この SQL では空かないものに使われているか */
  private isTaken(slot: string, name: string, table: string): boolean {
    const used =
      slot === relationSlot(name)
        ? this.facts.names.has(name)
        : this.facts.constraints.get(table)?.has(name) === true;
    return used && this.lookup.freeing(slot) === undefined;
  }
  private slotProblem(d: Difference, name: string): Message | undefined {
    if (byteLength(name) > MAX_NAME) return longName(name);
    return this.takes(d).some((slot) => this.isTaken(slot, name, d.table ?? d.name))
      ? nameTaken(name)
      : undefined;
  }

  private renamed(d: Difference): Held {
    const name = d.object === "primaryKey" ? this.primaryKeyName(d.table as string) : d.name;
    const problem = this.slotProblem(d, name);
    if (problem !== undefined) return held("cannot", problem);
    return held("mayFail", message("hold.keyRenamed"));
  }

  /** 今あるテーブルに付ける、主キーかユニーク制約 */
  private newKey(d: Difference, h: Held): Held {
    const table = d.table as string;
    const name = d.object === "primaryKey" ? this.primaryKeyName(table) : d.name;
    const problem =
      this.slotProblem(d, name) ?? this.unsorted(table, (d.mine as { columns: string[] }).columns);
    if (problem !== undefined) return held("cannot", problem);
    return this.withOptions(d, dropsKey(d) ? this.lostKey(d, h) : h);
  }
  private unsorted(table: string, columns: readonly string[]): Message | undefined {
    const t = this.wanted.get(table);
    const type = columns
      .map((name) => t?.columns.find((c) => c.name === name))
      .map((c) => c && resolveType(this.mine, c))
      .find((x) => x !== undefined && !isSorted(x));
    return type === undefined ? undefined : message("hold.unsortable", { type });
  }

  private nameProblem(names: readonly string[], columns: readonly string[]): Message | undefined {
    const long = [...names, ...columns].find((n) => byteLength(n) > MAX_NAME);
    if (long !== undefined) return longName(long);
    const taken = names.find((n) => this.isTaken(relationSlot(n), n, ""));
    if (taken !== undefined) return nameTaken(taken);
    const system = columns.find((c) => SYSTEM_COLUMNS.test(c));
    return system === undefined ? undefined : systemName(system);
  }

  private typeProblem(c: Column): Message | undefined {
    const type = resolveType(this.mine, c);
    return this.typeText(type) === undefined ? message("hold.unknownType", { type }) : undefined;
  }

  // ---- テーブル ----

  private newTable(t: Table): Verdict {
    const problem =
      this.nameProblem(
        namesIn(t),
        t.columns.map((c) => c.name),
      ) ?? t.columns.map((c) => this.typeProblem(c)).find((p) => p !== undefined);
    if (problem !== undefined) return held("cannot", problem);
    const constraints = [...(t.primaryKey ? [t.primaryKey] : []), ...(t.uniques ?? [])];
    if (new Set(constraints.map((k) => JSON.stringify(k.columns))).size < constraints.length)
      return held("cannot", message("hold.sameKeys"));
    const type = (name: string) => resolveType(this.mine, t.columns.find((c) => c.name === name) as Column);
    const sorted = [
      ...(t.primaryKey?.columns ?? []),
      ...(t.uniques ?? []).flatMap((u) => u.columns),
      ...(t.indexes ?? []).flatMap((i) => i.columns.map((c) => c.name)),
    ];
    const unsorted = sorted.find((c) => !isSorted(type(c)));
    if (unsorted !== undefined) return held("cannot", message("hold.unsortable", { type: type(unsorted) }));
    const odd = t.columns.find(
      (c) => c.default !== undefined && !this.isUsableDefault(c.default, type(c.name)),
    );
    if (odd !== undefined) return held("mayFail", message("hold.unknownDefault", { name: idName(odd.name) }));
    return "safe";
  }

  private lostTable(d: Difference): Held {
    return this.losing(d, message("hold.losesData"));
  }

  // ---- カラム ----

  private isUsableDefault(expression: string, type: string): boolean {
    return isConstant(expression, type) || isKnownCall(expression, type);
  }

  private column(d: Difference): Verdict {
    const table = d.table as string;
    if (d.op === "remove") return this.newColumn(this.wanted.get(table) as Table, d.mine as Column);
    if (d.op === "add") {
      return this.losing(d, message("hold.losesData"));
    }
    const c = this.tables.get(table)?.columns.find((x) => x.name === d.name) as Column;
    if (this.hasNote("generated", table, d.name)) return held("cannot", message("hold.generated"));
    switch (d.field) {
      case "type":
        return this.type(table, c, d);
      case "notNull":
        if (d.mine === true) return guided("mayFail", message("hold.notNull"));
        if (this.facts.replicaIndex.has(table)) return held("mayFail", message("hold.replicaIdentity"));
        return "safe";
      case "identity":
        if (d.mine === undefined) return held("loses", message("hold.identityLost"));
        if (d.theirs === undefined) return held("mayFail", message("hold.identityAdded"));
        return held("mayFail", message("hold.identityMode"));
      case "default":
        return this.default(table, c, d);
      default:
        return held("cannot", message("hold.noSql"));
    }
  }

  private newColumn(t: Table, c: Column): Verdict {
    const type = resolveType(this.mine, c);
    const problem = this.nameProblem([], [c.name]) ?? this.typeProblem(c);
    if (problem !== undefined) return held("cannot", problem);
    if (c.identity !== undefined || isSerial(type)) return guided("mayFail", message("hold.numbered"));
    if (c.default !== undefined)
      return isConstant(c.default, type)
        ? this.requiredByKey(t, c)
        : guided("mayFail", message("hold.filled"));
    if (impliedRequired("postgresql", t, c) || c.notNull) return guided("mayFail", message("hold.required"));
    return "safe";
  }
  /** 主キーのカラムは、主キーを付けるまで必須にならない。必須と書いてあれば、先に必須になる */
  private requiredByKey(t: Table, c: Column): Verdict {
    return impliedRequired("postgresql", t, c) && !c.notNull
      ? guided("mayFail", message("hold.withPrimaryKey"))
      : "safe";
  }

  private type(table: string, c: Column, d: Difference): Verdict {
    const [to, from] = [String(d.mine), String(d.theirs)];
    if (c.domain !== undefined) return held("cannot", message("hold.domain", { name: idName(c.domain) }));
    const quick = widening(from, to) !== undefined;
    if (this.hasNote("collation", table, c.name)) return guided("cannot", message("hold.collation"));
    if (this.hasNote("identityOption", table, c.name))
      return guided("cannot", message("hold.identityOptions"));
    const impossible = quick ? undefined : this.typeCannot(table, c, from, to);
    if (impossible !== undefined) return guided("cannot", impossible);
    const uses = this.usesOf(table, c.name);
    const silent = quick ? undefined : lossOf("x", from, to).silent;
    const [first, ...rest] = [
      ...(quick ? [] : [message("hold.typeValues"), ...(silent === undefined ? [] : [silent])]),
      ...(uses.length > 0 ? [message("hold.typeUses", { uses: listUses(uses) })] : []),
    ];
    if (first !== undefined) {
      const reason = sentences(first, ...rest);
      const h = guided(quick ? "mayFail" : "loses", reason);
      const blocks = this.typeBlocks(table, c.name);
      if (blocks.length === 0) return h;
      return {
        ...h,
        reason: sentences(reason, message("hold.typeBlocked", { uses: listUses(blocks) })),
        closed: true,
      };
    }
    if (c.default !== undefined && !isConstant(c.default, from))
      return guided("mayFail", message("hold.oldDefault"));
    if (isSerial(from) && !this.sequenceOf(table, c.name))
      return guided("cannot", message("hold.unknownSequence"));
    return "safe";
  }
  /** 残っていると、型の変更を失敗させるもの */
  private typeBlocks(table: string, column: string): Fallout[] {
    return (this.falloutOf.get(table) ?? []).filter(
      (f) =>
        f.column === column &&
        f.fate === "blocks" &&
        f.kind !== "default" &&
        !(f.kind === "foreignKey" && f.owner !== undefined) &&
        this.lookup.releasing(f) === undefined,
    );
  }
  /** 型を変える間はデフォルトを外すので、変えたあとにモデルのデフォルトを付け直せば、必ず合う */
  private resetsWithType(d: Difference): boolean {
    if (d.object !== "column" || d.field !== "default" || d.mine === undefined) return false;
    const type = this.lookup.find("column", d.table, d.name, "type");
    if (!type) return false;
    const to = String(type.mine);
    return (
      castPath(String(type.theirs), to, this.facts.casts) === "using" &&
      this.isUsableDefault(String(d.mine), to)
    );
  }
  private typeCannot(table: string, c: Column, from: string, to: string): Message | undefined {
    if (isSerial(from) || isSerial(to)) return message("hold.serial");
    const [a, b] = [this.typeText(from), this.typeText(to)];
    if (a === undefined || b === undefined)
      return message("hold.unknownType", { type: b === undefined ? to : from });
    const path = castPath(from, to, this.facts.casts);
    if (path === undefined) return message("hold.noCast", { from, to });
    const wanted = this.wanted.get(table);
    const keys = [
      ...(wanted?.primaryKey?.columns ?? []),
      ...(wanted?.uniques ?? []).flatMap((u) => u.columns),
      ...(wanted?.indexes ?? []).flatMap((i) => i.columns.map((x) => x.name)),
    ];
    if (keys.includes(c.name) && !isSorted(to)) return message("hold.unsortable", { type: to });
    const next = wanted?.columns.find((x) => x.name === c.name)?.default;
    if (
      path === "using" &&
      c.default !== undefined &&
      !this.lookup.find("column", table, c.name, "default") &&
      (next === undefined || !this.isUsableDefault(next, to))
    )
      return message("hold.defaultStays");
    return undefined;
  }
  sequenceOf(table: string, column: string): string | undefined {
    const found = this.facts.sequences.filter((s) => s.table === table && s.column === column);
    return found.length === 1 ? found[0]?.sequence : undefined;
  }

  private default(table: string, c: Column, d: Difference): Verdict {
    const [to, from] = [d.mine, d.theirs] as (string | undefined)[];
    if (from !== undefined && /\bnextval\b/i.test(from)) return held("loses", message("hold.nextval"));
    if (to === undefined) return "safe";
    if (c.domain !== undefined)
      return held("mayFail", message("hold.domainRules", { name: idName(c.domain) }));
    const wanted = this.wanted.get(table)?.columns.find((x) => x.name === c.name) as Column;
    // 型の変更を SQL にするかどうかで変わらないように、両方の型で確かめる
    const [before, after] = [resolveType(this.now, c), resolveType(this.mine, wanted)];
    if (!this.isUsableDefault(to, after)) return held("mayFail", message("hold.defaultType"));
    return this.isUsableDefault(to, before)
      ? "safe"
      : held("mayFail", message("hold.defaultLater", { before, after }));
  }

  // ---- キーと外部キー ----

  private index(d: Difference): Verdict {
    if (d.op === "add") return this.lostKey(d, held("loses", message("hold.losesIndex")));
    const table = d.table as string;
    const index = d.mine as Index;
    const problem = this.slotProblem(d, index.name);
    if (problem !== undefined) return held("cannot", problem);
    if (d.op === "change") {
      const unsorted = this.unsorted(
        table,
        index.columns.map((c) => c.name),
      );
      if (unsorted !== undefined) return held("cannot", unsorted);
      const again = message("hold.rebuildIndex");
      return this.withOptions(
        d,
        this.lostKey(d, held("loses", index.unique ? sentences(again, message("hold.duplicates")) : again)),
      );
    }
    if (index.unique) return guided("mayFail", message("hold.duplicates"));
    const sizes = index.columns.map(({ name }) => {
      const c =
        this.tables.get(table)?.columns.find((x) => x.name === name) ??
        this.wanted.get(table)?.columns.find((x) => x.name === name);
      const model = this.tables.get(table)?.columns.some((x) => x.name === name) ? this.now : this.mine;
      return c === undefined ? undefined : keySize(resolveType(model, c));
    });
    if (sizes.some((s) => s === undefined) || sizes.reduce<number>((a, b) => a + (b ?? 0), 0) > MAX_KEY)
      return guided("mayFail", message("hold.longValues"));
    return "safe";
  }

  /** 値に関係なく、DB が断る外部キー */
  private referProblem(r: Relation): Held | undefined {
    if (byteLength(r.name) > MAX_NAME) return held("cannot", message("hold.longConstraint"));
    if (this.isTaken(constraintSlot(r.child.table, r.name), r.name, r.child.table))
      return held("cannot", message("hold.constraintTaken", { name: idName(r.name) }));
    const parent = this.tables.get(r.parent.table);
    if (!parent) return undefined;
    if (this.facts.unlogged.has(parent.name) && !this.facts.unlogged.has(r.child.table))
      return held("cannot", message("hold.unlogged", { name: idName(parent.name) }));
    const loose = r.parent.columns.find((c) => this.facts.looseCollations.get(parent.name)?.has(c));
    if (loose !== undefined) return held("cannot", message("hold.looseCollation", { name: idName(loose) }));
    const wanted = sortedNames(r.parent.columns);
    const unusable = this.facts.unusableKeys.get(parent.name);
    if (keysOf(parent).some((k) => sortedNames(k.columns) === wanted && unusable?.has(k.name)))
      return held("cannot", message("hold.unusableKey"));
    return undefined;
  }

  /** 新しいテーブルからの参照。行がないので、親のない行もない */
  private newRelation(r: Relation): Verdict {
    const parent = this.tables.get(r.parent.table);
    const child = this.wanted.get(r.child.table);
    if (!child) return held("cannot", message("hold.noChild"));
    const problem = this.referProblem(r);
    if (problem) return problem;
    if (!parent) return "safe";
    const wanted = sortedNames(r.parent.columns);
    if (!keysOf(parent).some((k) => sortedNames(k.columns) === wanted))
      return held("mayFail", message("hold.notKeyYet"));
    const fits = r.parent.columns.every((name, i) => {
      const from = parent.columns.find((c) => c.name === name);
      const to = child.columns.find((c) => c.name === r.child.columns[i]);
      if (!from || !to) return false;
      const [a, b] = [resolveType(this.now, from), resolveType(this.mine, to)].map(referenceType) as [
        string,
        string,
      ];
      if (this.compared(a) === this.compared(b)) return true;
      return isBuiltin(a) && isBuiltin(b) && !isWiderNumber(a, b) && comparable(a, b) !== "impossible";
    });
    return fits ? "safe" : held("mayFail", message("hold.referenceType"));
  }
}

/** テーブルと一緒に作る、テーブル、主キー、ユニーク制約、インデックスの名前 */
export const namesIn = (t: Table): string[] => [
  t.name,
  ...(t.primaryKey ? [t.primaryKey.name ?? defaultPrimaryKeyName(t.name)] : []),
  ...[...(t.uniques ?? []), ...(t.indexes ?? [])].map((k) => k.name),
];

/** 改名する前の名前を、改名したあとの名前から引く */
export interface OldNames {
  table(name: string): string;
  column(table: string, name: string): string;
}

/** 変更を、DB に対してすることとして書く。DB だけにあるものは、消すことになる */
export function describeAction(d: Difference): Message {
  const object = objectLabel(d.object);
  if (d.op === "remove") return message("action.add", { object });
  if (d.op === "add") return message("action.drop", { object });
  if (d.field === "notNull" && (d.mine === true) !== (d.theirs === true))
    return message(d.mine === true ? "action.setNotNull" : "action.dropNotNull");
  const field = d.field === undefined ? object : fieldLabel(d.field);
  const what = d.op === "rename" ? message("action.name", { object }) : field;
  if (d.field === "description" || d.field === "columnOrder" || d.field === "sql" || d.field === undefined)
    return message("action.change", { what });
  const text = (v: unknown): Text => {
    if (v === undefined || v === false) return message("value.none");
    if (v === true) return message("value.set");
    return typeof v === "string" ? v : "…";
  };
  return message("action.values", { what, from: text(d.theirs), to: text(d.mine) });
}
