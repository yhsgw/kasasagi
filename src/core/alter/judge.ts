// 違いを 1 つずつ調べ、DB を変える SQL にしてよいかを決める。
// 「安全」は、今のデータに関係なく成功し、値も、図にできない定義も変えないもの。確かめられなければ、安全にしない。
import type { Difference, Note } from "../compare/diff.ts";
import { idName, impliedRequired } from "../compare/diff.ts";
import { fieldLabel, objectLabel } from "../compare/report.ts";
import { comparedType } from "../compare/types.ts";
import { byteLength, defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import {
  comparable,
  isBuiltin,
  isSerial,
  isWiderNumber,
  referenceType,
} from "../dialects/postgresql/types.ts";
import { type Column, type Index, type Model, type Relation, resolveType, type Table } from "../model.ts";
import type { Facts, Use } from "./facts.ts";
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
}
export type Verdict = "safe" | Held;

const held = (risk: Risk, reason: string): Held => ({ risk, reason });
const guided = (risk: Risk, reason: string): Held => ({ risk, reason, guide: true });

/** PostgreSQL がどのテーブルにも付けるカラム */
const SYSTEM_COLUMNS = /^(tableoid|xmin|cmin|xmax|cmax|ctid)$/;
const MAX_NAME = 63;

const describeUse = (u: Use): string => (u.name === "" ? u.kind : `${u.kind} ${idName(u.name)}`);
export const listUses = (uses: readonly Use[]): string => [...new Set(uses.map(describeUse))].join("、");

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

  constructor(
    mine: Model,
    now: Model,
    facts: Facts,
    notes: readonly Note[],
    candidates: ReadonlyMap<string, readonly string[]>,
  ) {
    this.mine = mine;
    this.now = now;
    this.facts = facts;
    this.notes = notes;
    this.candidates = candidates;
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

  judge(d: Difference): Verdict {
    if (d.hidden) return held("unsure", "権限が足りず、見えていないだけかもしれません");
    if (d.certainty === "unreadable")
      return held("unsure", `DB から読めないので、比べられません${d.because ? `(${d.because.kind})` : ""}`);
    if (d.certainty === "review")
      return held(
        "unsure",
        d.likelySame ? "書き方だけの違いに見えますが、確かではありません" : "同じとも違うとも言い切れません",
      );
    const others = this.candidates.get(d.id);
    if (others) return this.maybeRenamed(d, others);
    if (d.group === "description") return held("outside", "論理名とコメントの違いは、対象にしていません");
    if (d.group === "order") return held("outside", "PostgreSQL では、カラムの順番を変えられません");
    if (d.object === "view" || this.isView(d.table)) return held("cannot", "ビューの SQL は作りません");
    const linked = this.facts.linked.get(d.table ?? d.name);
    if (linked !== undefined && !(d.object === "table" && d.op === "remove"))
      return held("cannot", `${linked}。変更が、ほかのテーブルにも及びます`);
    if (d.field === "name")
      return held("mayFail", "この名前を使う SQL があると、動かなくなります。名前を変える SQL は作りません");
    switch (d.object) {
      case "table":
        return d.op === "remove" ? this.newTable(d.mine as Table) : this.lostTable(d);
      case "column":
        return this.column(d);
      case "primaryKey":
        if (d.op === "add") return held("loses", "主キーがなくなります");
        return guided("mayFail", "重なる値か空の値があると失敗します");
      case "unique":
        if (d.op === "add") return held("loses", "重なる値を防ぐ制約がなくなります");
        return guided("mayFail", "重なる値があると失敗します");
      case "index":
        return this.index(d);
      case "relation":
        if (d.op === "add") return held("loses", "親のない行を防ぐ制約がなくなります");
        if (d.op === "remove" && !this.tables.has(d.table as string))
          return this.newRelation(d.mine as Relation);
        return guided("mayFail", "親のない行があると失敗します");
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
  private hasNote(code: Note["code"], name: string): boolean {
    return this.notes.some((n) => n.code === code && n.name === name);
  }

  // ---- 名前と型 ----

  private nameProblem(names: readonly string[], columns: readonly string[]): string | undefined {
    const long = [...names, ...columns].find((n) => byteLength(n) > MAX_NAME);
    if (long !== undefined) return `名前 ${idName(long)} が長く、DB で途中までになります`;
    const taken = names.find((n) => this.facts.names.has(n));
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
    const keys = [...(t.uniques ?? []), ...(t.indexes ?? [])];
    const names = [
      t.name,
      ...(t.primaryKey ? [t.primaryKey.name ?? defaultPrimaryKeyName(t.name)] : []),
      ...keys.map((k) => k.name),
    ];
    const problem =
      this.nameProblem(
        names,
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
    const uses = this.usesOf(d.name).filter((u) => u.kind !== "インデックス");
    return held(
      "loses",
      `中のデータが消えます${uses.length > 0 ? `。使っているもの: ${listUses(uses)}` : ""}`,
    );
  }

  // ---- カラム ----

  private isUsableDefault(expression: string, type: string): boolean {
    return isConstant(expression, type) || isKnownCall(expression, type);
  }

  private column(d: Difference): Verdict {
    const table = d.table as string;
    if (d.op === "remove") return this.newColumn(this.wanted.get(table) as Table, d.mine as Column);
    if (d.op === "add") {
      const uses = this.usesOf(table, d.name).filter((u) => u.column !== undefined);
      const more = uses.length > 0 ? `。使っているもの: ${listUses(uses)}` : "";
      return held("loses", `中のデータが消えます${more}`);
    }
    const c = this.tables.get(table)?.columns.find((x) => x.name === d.name) as Column;
    if (this.hasNote("generated", `${table}.${d.name}`))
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
        if (d.theirs === undefined) return held("mayFail", "採番が 1 から始まり、今ある値と重なります");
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
    if (widening(from, to) === undefined)
      return guided("loses", "値が変わるか、今の値によって失敗することがあります");
    if (this.hasNote("collation", `${table}.${c.name}`))
      return guided("cannot", "型を変えると、カラムの照合順序の指定が消えます");
    if (this.hasNote("identityOption", `${table}.${c.name}`))
      return guided("cannot", "開始値や増分などを指定した採番のカラムです");
    const uses = this.usesOf(table, c.name);
    if (uses.length > 0)
      return guided(
        "mayFail",
        `失敗するか、図にできない定義が変わるおそれがあります。使っているか、使っているかもしれないもの: ${listUses(uses)}`,
      );
    if (c.default !== undefined && !isConstant(c.default, from))
      return guided("mayFail", "今のデフォルトを、新しい型に直せるかを確かめられません");
    if (isSerial(from) && !this.sequenceOf(table, c.name))
      return guided("cannot", "採番に使っているシーケンスが分かりません");
    return "safe";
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
    if (d.op === "add") return held("loses", "インデックスがなくなり、遅くなることがあります");
    if (d.op === "change") return held("loses", "今のインデックスを消して、作り直す必要があります");
    const table = d.table as string;
    const index = d.mine as Index;
    const problem = this.nameProblem([index.name], []);
    if (problem !== undefined) return held("cannot", problem);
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

  /** 新しいテーブルからの参照。行がないので、親のない行もない */
  private newRelation(r: Relation): Verdict {
    if (byteLength(r.name) > MAX_NAME) return held("cannot", "名前が長く、DB で途中までになります");
    const parent = this.tables.get(r.parent.table);
    const child = this.wanted.get(r.child.table);
    if (!child) return held("cannot", "子のテーブルがありません");
    if (!parent) return "safe";
    if (this.facts.unlogged.has(parent.name))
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
    const wanted = [...r.parent.columns].sort().join("\n");
    const unusable = this.facts.unusableKeys.get(parent.name);
    const keys = [
      ...(parent.primaryKey
        ? [
            {
              name: parent.primaryKey.name ?? defaultPrimaryKeyName(parent.name),
              columns: parent.primaryKey.columns,
            },
          ]
        : []),
      ...(parent.uniques ?? []),
      ...(parent.indexes ?? [])
        .filter((i) => i.unique)
        .map((i) => ({ name: i.name, columns: i.columns.map((c) => c.name) })),
    ].filter((k) => [...k.columns].sort().join("\n") === wanted);
    if (keys.length === 0)
      return held("mayFail", "参照先のカラムが、DB ではまだ主キーでもユニークでもありません");
    if (keys.some((k) => unusable?.has(k.name)))
      return held("cannot", "参照先のキーに、図にできない指定があります");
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

/** 変更を、DB に対してすることとして書く。DB だけにあるものは、消すことになる */
export function describeAction(d: Difference): string {
  const object = objectLabel(d.object);
  if (d.op === "remove") return `${object}を足す`;
  if (d.op === "add") return `${object}を消す`;
  const what = d.op === "rename" ? `${object}の名前` : d.field === undefined ? object : fieldLabel(d.field);
  if (d.field === "description" || d.field === "columnOrder" || d.field === "sql" || d.field === undefined)
    return `${what}を変える`;
  const text = (v: unknown) =>
    v === undefined || v === false ? "なし" : v === true ? "あり" : typeof v === "string" ? v : "…";
  return `${what}を ${text(d.theirs)} から ${text(d.mine)} に変える`;
}
