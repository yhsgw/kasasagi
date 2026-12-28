// 違いを 1 つずつ調べ、DB を変える SQL にしてよいかを決める。
// 「安全」は、今のデータに関係なく成功し、値も、図にできない定義も変えないもの。確かめられなければ、安全にしない。
import { translator } from "../../i18n/message.ts";
import type { Difference, Note } from "../compare/diff.ts";
import { idName, impliedRequired } from "../compare/diff.ts";
import { fieldLabel, noteText, objectLabel } from "../compare/report.ts";
import { comparedType } from "../compare/types.ts";
import { NOTE_NAMES as NOTE_MESSAGES } from "../dialects/note-text.ts";
import type { NoteCode } from "../dialects/notes.ts";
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
import { constraintSlot, linkedReason, MAX_NAME, relationSlot, SYSTEM_COLUMNS } from "./renames.ts";
import { isConstant, isKnownCall, isSorted, keySize, MAX_KEY, widening } from "./values.ts";

/**
 * mayFail は今のデータによって失敗するか、既存の行に意図しない値が入るもの、loses は戻せなくなるもの、
 * cannot は確かな SQL を書けないもの、rename は改名の候補、unsure は同じとも違うとも言い切れないもの、
 * outside は対象にしていないもの
 */
export type Risk = "mayFail" | "loses" | "cannot" | "rename" | "unsure" | "outside";

export interface Held {
  risk: Risk;
  reason: string;
  /** 止めずに変える手順の文書が役に立つもの */
  guide?: true;
  /** 失敗すると分かっているので、指定しても SQL にしないもの */
  closed?: true;
  /** 言い切れない違いでも、モデルのとおりにすれば必ず合うもの */
  open?: true;
}
export type Verdict = "safe" | Held;

const sortedNames = (names: readonly string[]): string => [...names].sort().join("\n");
const held = (risk: Risk, reason: string): Held => ({ risk, reason });
const guided = (risk: Risk, reason: string): Held => ({ risk, reason, guide: true });

/** 指定すれば、SQL にできるもの */
export const canInclude = (h: Held): boolean =>
  h.closed !== true && (h.open === true || h.risk === "mayFail" || h.risk === "loses");

const { say } = translator("ja");
export const NOTE_NAMES = Object.fromEntries(
  Object.entries(NOTE_MESSAGES).map(([code, text]) => [code, say(text)]),
) as Record<NoteCode, string>;
/** 図にできないものの、人が読む文 */
export const writtenNote = (n: Note) => {
  const { kind, name, detail } = noteText(n);
  return { kind: say(kind), name: say(name), detail: say(detail) };
};

/** 変更の影響を受けるもの。unique は、ユニーク制約 */
type Kind = Fallout["kind"] | "primaryKey" | "unique";
export const KIND_NAMES: Record<Kind, string> = {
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
  unique: "ユニーク制約",
  generatedColumn: "生成列",
  function: "関数",
  publication: "パブリケーション",
  otherDefinition: "ほかの定義",
};
export type Named = { kind: Kind; name: string } & Partial<Pick<Fallout, "table" | "owner">>;
const describeUse = (u: Named): string => {
  const kind = KIND_NAMES[u.kind];
  if (u.name === "") return kind;
  // ほかのテーブルのものなら、テーブルの名前も書く
  const isFar = u.owner !== undefined && u.owner !== u.table;
  return `${kind} ${isFar ? `${idName(u.owner as string)}.` : ""}${idName(u.name)}`;
};
export const listUses = (uses: readonly Named[]): string => [...new Set(uses.map(describeUse))].join("、");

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
    if (d.hidden) return held("unsure", "権限が足りず、見えていないだけかもしれません");
    if (d.certainty === "unreadable")
      return held(
        "unsure",
        `DB から読めないので、比べられません${d.because ? `(${writtenNote(d.because).kind})` : ""}`,
      );
    if (d.certainty === "review")
      return {
        ...held(
          "unsure",
          d.likelySame
            ? "書き方だけの違いに見えますが、確かではありません"
            : "同じとも違うとも言い切れません",
        ),
        ...(this.resetsWithType(d) ? { open: true as const } : {}),
      };
    const others = this.candidates.get(d.id);
    if (others && !apart) return this.maybeRenamed(d, others);
    if (d.group === "description") return held("outside", "論理名とコメントの違いは、対象にしていません");
    if (d.group === "order") return held("outside", "PostgreSQL では、カラムの順番を変えられません");
    if (d.object === "view" || this.isView(d.table)) return held("cannot", "ビューの SQL は作りません");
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
        if (d.op === "add") return this.lostKey(d, held("loses", "主キーがなくなります"));
        return this.newKey(d, guided("mayFail", "重なる値か空の値があると失敗します"));
      case "unique":
        if (d.op === "add") return this.lostKey(d, held("loses", "重なる値を防ぐ制約がなくなります"));
        return this.newKey(d, guided("mayFail", "重なる値があると失敗します"));
      case "index":
        return this.index(d);
      case "relation":
        if (d.op === "add") return held("loses", "親のない行を防ぐ制約がなくなります");
        if (d.op === "remove" && !this.tables.has(d.table as string))
          return this.newRelation(d.mine as Relation);
        return (
          this.referProblem(d.mine as Relation) ??
          this.withOptions(d, guided("mayFail", "親のない行があると失敗します"))
        );
      default:
        return held("cannot", "この違いを直す SQL は作れません");
    }
  }

  private isView(name: string | undefined): boolean {
    return name !== undefined && [...this.mine.views, ...this.now.views].some((v) => v.name === name);
  }

  private maybeRenamed(d: Difference, others: readonly string[]): Held {
    const names = others.map(idName).join("、");
    const other = d.op === "add" ? `モデルだけにある ${names}` : `DB だけにある ${names}`;
    return held("rename", `${other} と、名前だけが違うのかもしれません`);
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
  optionsOf(table: string, name: string): string[] {
    const at = `${this.old.table(table)}.${name}`;
    return this.notes
      .filter(
        (n) =>
          (n.code === "constraintOption" && n.name === at) || (n.code === "indexOption" && n.name === name),
      )
      .map((n) => writtenNote(n).detail.replaceAll("\n", "、"));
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
      : { ...h, reason: `${h.reason}。付け直すので、図にできない指定(${options.join("、")})は消えます` };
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
  private losing(d: Difference, reason: string): Held {
    const table = d.table ?? d.name;
    const { goes, blocks } = this.falloutFor(d);
    const names = goes.length > 0 ? [listUses(goes)] : [];
    const isGranted = this.facts.privileges.some(
      (p) => p.table === table && (d.object === "table" || p.column === d.name),
    );
    if (isGranted) names.push("付けた権限");
    // トリガーの関数の本文は調べられない。使っていれば、消したあとの書き込みが失敗する
    const triggers =
      d.object === "column"
        ? this.usesOf(table, d.name).filter((u) => u.kind === "trigger" && u.column === undefined)
        : [];
    const also = [
      ...(names.length > 0 ? [`。一緒に消えるもの: ${names.join("、")}`] : []),
      ...(triggers.length > 0
        ? [`。${listUses(triggers)} の関数がこのカラムを使っていれば、流したあとの書き込みが失敗します`]
        : []),
    ].join("");
    if (blocks.length === 0) return held("loses", `${reason}${also}`);
    return {
      ...held(
        "loses",
        `${reason}${also}。使っているものがあるので、このままでは失敗します: ${listUses(blocks)}。先に、それを消すか、使わないように直してください`,
      ),
      closed: true,
    };
  }
  private lostKey(d: Difference, h: Held): Held {
    // 外部キーは、代わりのキーがあるかを別に調べる
    const blocks = this.falloutFor(d).blocks.filter((f) => f.kind !== "foreignKey" || f.owner === undefined);
    if (blocks.length === 0) return h;
    return {
      ...h,
      reason: `${h.reason}。使っているものがあるので、このままでは失敗します: ${listUses(blocks)}。先に、それを消すか、使わないように直してください`,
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
  private slotProblem(d: Difference, name: string): string | undefined {
    if (byteLength(name) > MAX_NAME) return `名前 ${idName(name)} が長く、DB で途中までになります`;
    return this.takes(d).some((slot) => this.isTaken(slot, name, d.table ?? d.name))
      ? `名前 ${idName(name)} が、DB のほかのもので使われています`
      : undefined;
  }

  private renamed(d: Difference): Held {
    const name = d.object === "primaryKey" ? this.primaryKeyName(d.table as string) : d.name;
    const problem = this.slotProblem(d, name);
    if (problem !== undefined) return held("cannot", problem);
    return held("mayFail", "この名前を使う SQL があると、動かなくなります");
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
  private unsorted(table: string, columns: readonly string[]): string | undefined {
    const t = this.wanted.get(table);
    const type = columns
      .map((name) => t?.columns.find((c) => c.name === name))
      .map((c) => c && resolveType(this.mine, c))
      .find((x) => x !== undefined && !isSorted(x));
    return type === undefined ? undefined : `型 ${type} を、キーやインデックスに使えるかを確かめられません`;
  }

  private nameProblem(names: readonly string[], columns: readonly string[]): string | undefined {
    const long = [...names, ...columns].find((n) => byteLength(n) > MAX_NAME);
    if (long !== undefined) return `名前 ${idName(long)} が長く、DB で途中までになります`;
    const taken = names.find((n) => this.isTaken(relationSlot(n), n, ""));
    if (taken !== undefined) return `名前 ${idName(taken)} が、DB のほかのもので使われています`;
    const system = columns.find((c) => SYSTEM_COLUMNS.test(c));
    return system === undefined ? undefined : `${system} は、PostgreSQL が使う名前です`;
  }

  private typeProblem(c: Column): string | undefined {
    const type = resolveType(this.mine, c);
    return this.typeText(type) === undefined ? `型 ${type} が DB で使えるかを、確かめられません` : undefined;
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
      return held(
        "cannot",
        "主キーとユニーク制約に、同じカラムのものがあります。PostgreSQL は 1 つにまとめるので、モデルのとおりになりません",
      );
    const type = (name: string) => resolveType(this.mine, t.columns.find((c) => c.name === name) as Column);
    const sorted = [
      ...(t.primaryKey?.columns ?? []),
      ...(t.uniques ?? []).flatMap((u) => u.columns),
      ...(t.indexes ?? []).flatMap((i) => i.columns.map((c) => c.name)),
    ];
    const unsorted = sorted.find((c) => !isSorted(type(c)));
    if (unsorted !== undefined)
      return held("cannot", `型 ${type(unsorted)} を、キーやインデックスに使えるかを確かめられません`);
    const odd = t.columns.find(
      (c) => c.default !== undefined && !this.isUsableDefault(c.default, type(c.name)),
    );
    if (odd !== undefined)
      return held("mayFail", `${idName(odd.name)} のデフォルトが DB で使えるかを、確かめられません`);
    return "safe";
  }

  private lostTable(d: Difference): Held {
    return this.losing(d, "中のデータが消えます");
  }

  // ---- カラム ----

  private isUsableDefault(expression: string, type: string): boolean {
    return isConstant(expression, type) || isKnownCall(expression, type);
  }

  private column(d: Difference): Verdict {
    const table = d.table as string;
    if (d.op === "remove") return this.newColumn(this.wanted.get(table) as Table, d.mine as Column);
    if (d.op === "add") {
      return this.losing(d, "中のデータが消えます");
    }
    const c = this.tables.get(table)?.columns.find((x) => x.name === d.name) as Column;
    if (this.hasNote("generated", table, d.name))
      return held("cannot", "生成列です。モデルでは、式を扱えません");
    switch (d.field) {
      case "type":
        return this.type(table, c, d);
      case "notNull":
        if (d.mine === true)
          return guided("mayFail", "空の値があると失敗します。確かめる間は、表を読み書きできません");
        if (this.facts.replicaIndex.has(table))
          return held("mayFail", "レプリケーションで行を見分けるカラムなら、失敗します");
        return "safe";
      case "identity":
        if (d.mine === undefined) return held("loses", "採番が止まり、値を書かない INSERT が失敗します");
        if (d.theirs === undefined)
          return held(
            "mayFail",
            "値を書いた INSERT の動きが変わります。番号は、今ある最大の値の次から始めます",
          );
        return held("mayFail", "値を書いた INSERT の動きが変わります");
      case "default":
        return this.default(table, c, d);
      default:
        return held("cannot", "この違いを直す SQL は作れません");
    }
  }

  private newColumn(t: Table, c: Column): Verdict {
    const type = resolveType(this.mine, c);
    const problem = this.nameProblem([], [c.name]) ?? this.typeProblem(c);
    if (problem !== undefined) return held("cannot", problem);
    if (c.identity !== undefined || isSerial(type))
      return guided("mayFail", "今ある行にも番号が付き、表の全部の行を書き直します");
    if (c.default !== undefined)
      return isConstant(c.default, type)
        ? this.requiredByKey(t, c)
        : guided(
            "mayFail",
            "定数だと確かめられないデフォルトです。今ある行にも値が入り、表の全部の行を書き直すことがあります",
          );
    if (impliedRequired("postgresql", t, c) || c.notNull)
      return guided("mayFail", "必須でデフォルトがないので、行があると失敗します");
    return "safe";
  }
  /** 主キーのカラムは、主キーを付けるまで必須にならない。必須と書いてあれば、先に必須になる */
  private requiredByKey(t: Table, c: Column): Verdict {
    return impliedRequired("postgresql", t, c) && !c.notNull
      ? guided("mayFail", "主キーと一緒に付けるカラムです")
      : "safe";
  }

  private type(table: string, c: Column, d: Difference): Verdict {
    const [to, from] = [String(d.mine), String(d.theirs)];
    if (c.domain !== undefined)
      return held("cannot", `DB の型 ${idName(c.domain)} は、条件の付いた独自の型(DOMAIN)です`);
    const quick = widening(from, to) !== undefined;
    if (this.hasNote("collation", table, c.name))
      return guided("cannot", "型を変えると、カラムの照合順序の指定が消えます");
    if (this.hasNote("identityOption", table, c.name))
      return guided("cannot", "開始値や増分などを指定した採番のカラムです");
    const impossible = quick ? undefined : this.typeCannot(table, c, from, to);
    if (impossible !== undefined) return guided("cannot", impossible);
    const uses = this.usesOf(table, c.name);
    const silent = quick ? undefined : lossOf("x", from, to).silent;
    const reason = [
      ...(quick
        ? []
        : [`値が変わるか、今の値によって失敗することがあります${silent === undefined ? "" : `。${silent}`}`]),
      ...(uses.length > 0
        ? [
            `失敗するか、図にできない定義が変わるおそれがあります。使っているか、使っているかもしれないもの: ${listUses(uses)}`,
          ]
        : []),
    ].join("。");
    if (reason !== "") {
      const h = guided(quick ? "mayFail" : "loses", reason);
      const blocks = this.typeBlocks(table, c.name);
      if (blocks.length === 0) return h;
      return {
        ...h,
        reason: `${reason}。残っていると失敗するもの: ${listUses(blocks)}。先に消し、型を変えたあとに作り直してください`,
        closed: true,
      };
    }
    if (c.default !== undefined && !isConstant(c.default, from))
      return guided("mayFail", "今のデフォルトを、新しい型に直せるかを確かめられません");
    if (isSerial(from) && !this.sequenceOf(table, c.name))
      return guided("cannot", "採番に使っているシーケンスが分かりません");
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
  private typeCannot(table: string, c: Column, from: string, to: string): string | undefined {
    if (isSerial(from) || isSerial(to))
      return "serial の採番を作り直す必要があります。自動採番(IDENTITY)への変更も含めて、SQL を作りません";
    const [a, b] = [this.typeText(from), this.typeText(to)];
    if (a === undefined || b === undefined)
      return `型 ${b === undefined ? to : from} が DB で使えるかを、確かめられません`;
    const path = castPath(from, to, this.facts.casts);
    if (path === undefined)
      return `${from} から ${to} への変換がありません。新しいカラムを作って、値を移してください`;
    const wanted = this.wanted.get(table);
    const keys = [
      ...(wanted?.primaryKey?.columns ?? []),
      ...(wanted?.uniques ?? []).flatMap((u) => u.columns),
      ...(wanted?.indexes ?? []).flatMap((i) => i.columns.map((x) => x.name)),
    ];
    if (keys.includes(c.name) && !isSorted(to))
      return `型 ${to} を、キーやインデックスに使えるかを確かめられません`;
    const next = wanted?.columns.find((x) => x.name === c.name)?.default;
    if (
      path === "using" &&
      c.default !== undefined &&
      !this.lookup.find("column", table, c.name, "default") &&
      (next === undefined || !this.isUsableDefault(next, to))
    )
      return "今のデフォルトを、新しい型に直せません。先にデフォルトを外してください";
    return undefined;
  }
  sequenceOf(table: string, column: string): string | undefined {
    const found = this.facts.sequences.filter((s) => s.table === table && s.column === column);
    return found.length === 1 ? found[0]?.sequence : undefined;
  }

  private default(table: string, c: Column, d: Difference): Verdict {
    const [to, from] = [d.mine, d.theirs] as (string | undefined)[];
    if (from !== undefined && /\bnextval\b/i.test(from))
      return held("loses", "採番が止まるか、番号が変わります");
    if (to === undefined) return "safe";
    if (c.domain !== undefined)
      return held("mayFail", `DB の型 ${idName(c.domain)} の条件に合うかを、確かめられません`);
    const wanted = this.wanted.get(table)?.columns.find((x) => x.name === c.name) as Column;
    // 型の変更を SQL にするかどうかで変わらないように、両方の型で確かめる
    const [before, after] = [resolveType(this.now, c), resolveType(this.mine, wanted)];
    if (!this.isUsableDefault(to, after))
      return held("mayFail", "このデフォルトが、カラムの型に合うかを確かめられません");
    return this.isUsableDefault(to, before)
      ? "safe"
      : held(
          "mayFail",
          `今の型 ${before} に入るかを確かめられません。型を ${after} に変えた後に、もう一度作ると SQL になります`,
        );
  }

  // ---- キーと外部キー ----

  private index(d: Difference): Verdict {
    if (d.op === "add")
      return this.lostKey(d, held("loses", "インデックスがなくなり、遅くなることがあります"));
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
      const again = "今のインデックスを消して、作り直す必要があります";
      return this.withOptions(
        d,
        this.lostKey(d, held("loses", index.unique ? `${again}。重なる値があると失敗します` : again)),
      );
    }
    if (index.unique) return guided("mayFail", "重なる値があると失敗します");
    const sizes = index.columns.map(({ name }) => {
      const c =
        this.tables.get(table)?.columns.find((x) => x.name === name) ??
        this.wanted.get(table)?.columns.find((x) => x.name === name);
      const model = this.tables.get(table)?.columns.some((x) => x.name === name) ? this.now : this.mine;
      return c === undefined ? undefined : keySize(resolveType(model, c));
    });
    if (sizes.some((s) => s === undefined) || sizes.reduce<number>((a, b) => a + (b ?? 0), 0) > MAX_KEY)
      return guided("mayFail", "長い値(2,700 バイトほど)があると失敗します");
    return "safe";
  }

  /** 値に関係なく、DB が断る外部キー */
  private referProblem(r: Relation): Held | undefined {
    if (byteLength(r.name) > MAX_NAME) return held("cannot", "名前が長く、DB で途中までになります");
    if (this.isTaken(constraintSlot(r.child.table, r.name), r.name, r.child.table))
      return held("cannot", `名前 ${idName(r.name)} が、このテーブルのほかの制約で使われています`);
    const parent = this.tables.get(r.parent.table);
    if (!parent) return undefined;
    if (this.facts.unlogged.has(parent.name) && !this.facts.unlogged.has(r.child.table))
      return held(
        "cannot",
        `参照先の ${idName(parent.name)} は UNLOGGED のテーブルなので、普通のテーブルからは参照できません`,
      );
    const loose = r.parent.columns.find((c) => this.facts.looseCollations.get(parent.name)?.has(c));
    if (loose !== undefined)
      return held(
        "cannot",
        `参照先の ${idName(loose)} は、違う文字を同じとみなす照合順序です。参照する側も同じ照合順序でないと、DB が断ることがあります`,
      );
    const wanted = sortedNames(r.parent.columns);
    const unusable = this.facts.unusableKeys.get(parent.name);
    if (keysOf(parent).some((k) => sortedNames(k.columns) === wanted && unusable?.has(k.name)))
      return held("cannot", "参照先のキーに、図にできない指定があります");
    return undefined;
  }

  /** 新しいテーブルからの参照。行がないので、親のない行もない */
  private newRelation(r: Relation): Verdict {
    const parent = this.tables.get(r.parent.table);
    const child = this.wanted.get(r.child.table);
    if (!child) return held("cannot", "子のテーブルがありません");
    const problem = this.referProblem(r);
    if (problem) return problem;
    if (!parent) return "safe";
    const wanted = sortedNames(r.parent.columns);
    if (!keysOf(parent).some((k) => sortedNames(k.columns) === wanted))
      return held("mayFail", "参照先のカラムが、DB ではまだ主キーでもユニークでもありません");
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
    return fits ? "safe" : held("mayFail", "参照先の DB の型と、合わないことがあります");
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
export function describeAction(d: Difference): string {
  const { say } = translator("ja");
  const object = say(objectLabel(d.object));
  if (d.op === "remove") return `${object}を足す`;
  if (d.op === "add") return `${object}を消す`;
  const what =
    d.op === "rename" ? `${object}の名前` : d.field === undefined ? object : say(fieldLabel(d.field));
  if (d.field === "description" || d.field === "columnOrder" || d.field === "sql" || d.field === undefined)
    return `${what}を変える`;
  const text = (v: unknown) =>
    v === undefined || v === false ? "なし" : v === true ? "あり" : typeof v === "string" ? v : "…";
  return `${what}を ${text(d.theirs)} から ${text(d.mine)} に変える`;
}
