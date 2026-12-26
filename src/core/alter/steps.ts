// 選んだ変更を、流す順番に並べた SQL の文にする。
import type { Difference } from "../compare/diff.ts";
import { idName } from "../compare/diff.ts";
import { placeOf } from "../compare/report.ts";
import { visible } from "../compare/safe-text.ts";
import { defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import {
  addForeignKey,
  columnLine,
  comments,
  createIndex,
  createTable,
  ident,
  type Qualify,
} from "../dialects/postgresql/ddl.ts";
import { canonicalType, isSerial, referenceType } from "../dialects/postgresql/types.ts";
import {
  type Column,
  compare,
  type Index,
  type Model,
  type PrimaryKey,
  type Relation,
  relationKey,
  resolveType,
  type Table,
  type Unique,
} from "../model.ts";
import { Checker, type Checks } from "./checks.ts";
import { castPath, convert, isText } from "./convert.ts";
import { describeAction, type Held, listUses, namesIn } from "./judge.ts";
import { dropsKey, keysOf } from "./needs.ts";
import type { Alteration } from "./plan.ts";
import { constraintSlot, inOrder, type Move, relationSlot } from "./renames.ts";
import { sequenceName } from "./sequences.ts";
import { isConstant, isKnownCall, isSorted, widening } from "./values.ts";

export interface Step {
  /** もとの違い。付け直す外部キーなら undefined */
  difference?: Difference;
  /** 変えるテーブル。前のものと違えば、見出しを書く */
  table: string;
  title: string;
  /** 指定して含めた変更の、危険 */
  held?: Held;
  checks?: Checks;
  /** 流したあとに、人がすること */
  after?: string[];
  /** 表を止める時間の注意 */
  time?: string;
  /** 止まる時間が、行の数で延びるか */
  slow?: true;
  sql: string[];
}

/** 流す順番 */
const Phase = {
  Rename: 0,
  DropRelation: 1,
  DropKey: 2,
  DropColumn: 3,
  DropTable: 4,
  RenameKey: 5,
  Table: 6,
  Column: 7,
  Key: 8,
  Identity: 9,
  Relation: 10,
} as const;
type Phase = (typeof Phase)[keyof typeof Phase];

const place = (d: Difference): string => visible(placeOf(d.table, d.name));
const FIELDS = [undefined, "notNull", "type", "default"];
const COLUMN_WAIT = "表の全部の行を確かめます。終わるまで、この表は読み書きできません";

export function stepsOf(a: Alteration, transaction: boolean): Step[] {
  return new Steps(a, transaction).run();
}

/** カラムのどの項目を先に変えるか。採番は外してから型を変え、必須は型を変えてから付ける */
function fieldRank(d: Difference): number {
  if (d.field === "identity" && d.mine === undefined) return 0.5;
  if (d.field === "notNull" && d.mine === true) return 9;
  const at = FIELDS.indexOf(d.field);
  return at < 0 ? 8 : at;
}

class Steps {
  private readonly a: Alteration;
  private readonly transaction: boolean;
  private readonly found: { phase: Phase; rank: readonly (string | number)[]; step: Step }[] = [];
  private readonly known: Model;
  private readonly checker: Checker;
  private readonly altered: ReadonlySet<string | undefined>;
  private readonly reattached: ReadonlySet<string>;
  private readonly chosen: ReadonlyMap<string, Difference>;

  constructor(a: Alteration, transaction: boolean) {
    this.a = a;
    this.transaction = transaction;
    this.known = {
      ...a.mine,
      domains: [],
      tables: a.mine.tables.map((t) => ({
        ...t,
        columns: t.columns.map((c) => {
          const type = resolveType(a.mine, c);
          return { ...c, domain: undefined, type: a.judge.typeText(type) ?? type };
        }),
      })),
    };
    this.altered = new Set(a.included.filter((d) => d.object === "column").map((d) => d.table));
    this.reattached = new Set(a.reattached.map(relationKey));
    this.chosen = new Map(a.included.map((d) => [d.id, d]));
    const [tables, goal] = [a.now, a.goal].map((m) => new Map(m.tables.map((t) => [t.name, t]))) as [
      Map<string, Table>,
      Map<string, Table>,
    ];
    this.checker = new Checker({
      schema: a.schema,
      before: (name) => {
        const t = tables.get(name);
        return (
          t && {
            name: a.renamed.oldTable(name),
            column: (n) => {
              const c = t.columns.find((x) => x.name === n);
              return c && { name: a.renamed.oldColumn(name, n), type: resolveType(a.now, c) };
            },
          }
        );
      },
      after: (name) => goal.get(name) as Table,
      type: (c) => {
        const type = resolveType(a.goal, c);
        return a.judge.typeText(type) ?? type;
      },
      collated: (table, column) => a.judge.hasNote("collation", table, column),
      loose: (table, column) => a.facts.looseCollations.get(table)?.has(column) === true,
      generated: (table, column) => a.judge.hasNote("generated", table, column),
    });
  }

  /** 探し先の設定で、別のスキーマを変えてしまわないように、いつもスキーマを書く */
  private readonly qualify: Qualify = (name) => `${ident(this.a.schema)}.${ident(name)}`;
  private alter(table: string): string {
    return `ALTER TABLE ${this.qualify(table)}`;
  }
  private tableOf(name: string): Table {
    return this.known.tables.find((t) => t.name === name) as Table;
  }

  private add(phase: Phase, rank: readonly (string | number)[], step: Step): void {
    this.found.push({ phase, rank, step });
  }
  /** 指定して含めたものにだけ、危険と、確かめる SELECT 文を付ける */
  private step(d: Difference, sql: string[], more: Partial<Step> = {}, checks?: () => Checks): Step {
    const verdict = this.a.verdicts.get(d.id);
    const held: Held | undefined =
      verdict === undefined || verdict === "safe"
        ? undefined
        : verdict.risk === "unsure"
          ? { risk: "mayFail", reason: "型と一緒に、モデルのデフォルトを付け直します" }
          : verdict;
    return {
      difference: d,
      table: d.table ?? d.name,
      title: `${place(d)}: ${visible(describeAction(d))}`,
      ...(held ? { held, ...(checks ? { checks: checks() } : {}) } : {}),
      ...more,
      sql,
    };
  }

  run(): Step[] {
    this.renames();
    const places = new Map(
      this.a.mine.tables.flatMap((t) =>
        t.columns.map((c, i) => [JSON.stringify([t.name, c.name]), i] as const),
      ),
    );
    for (const d of this.a.included) {
      const table = d.table ?? d.name;
      const at = places.get(JSON.stringify([d.table, d.name])) ?? 0;
      if (d.op === "rename" && (d.object === "table" || d.object === "column")) continue;
      if (d.field === "name") continue;
      if (d.object === "table") this.table(d);
      else if (d.object === "column") this.column(d, [table, d.op === "add" ? 0 : fieldRank(d), at, d.name]);
      else if (d.object === "relation") this.relation(d, [table, 0, 0, d.name]);
      else this.key(d, [table, 0, 0, d.name]);
    }
    this.keyNames();
    this.reattach();
    const order = (x: (typeof this.found)[number], y: (typeof this.found)[number]) => {
      if (x.phase !== y.phase) return x.phase - y.phase;
      for (let i = 0; i < x.rank.length; i++) {
        const [m, n] = [x.rank[i], y.rank[i]];
        const by = typeof m === "number" ? m - Number(n) : compare(String(m), String(n));
        if (by !== 0) return by;
      }
      return 0;
    };
    return this.found.toSorted(order).map((f) => f.step);
  }

  // ---- 改名 ----

  private renames(): void {
    const { moves, differences, oldTable } = this.a.renamed;
    for (const d of differences) {
      const own = moves.map((m, i) => ({ ...m, at: i })).filter((m) => m.id === d.id);
      const table = d.table ?? d.name;
      const uses = this.a.facts.uses.filter(
        (u) => u.table === table && (d.object === "table" || u.column === undefined || u.column === d.name),
      );
      const views = uses.filter((u) => u.kind === "ビュー");
      const triggers = uses.filter((u) => u.kind === "トリガー");
      own.forEach((m, i) => {
        const base = { table, difference: d };
        const [from, to] = [m.from, m.to].map((n) => visible(idName(n)));
        const step: Step =
          m.object === "primaryKey"
            ? {
                ...base,
                title: `${visible(idName(table))}: 主キーの名前も ${from} から ${to} に変える`,
                sql: [`${this.alter(table)} RENAME CONSTRAINT ${ident(m.from)} TO ${ident(m.to)};`],
              }
            : {
                ...base,
                title:
                  i === 0
                    ? `${place(d)}: ${visible(idName(oldTable(table)))}${d.object === "column" ? `.${visible(idName(String(d.theirs)))}` : ""} を ${visible(idName(d.name))} に改名する`
                    : `${place(d)}: 仮の名前 ${from} を ${to} に変える`,
                ...(i === 0
                  ? {
                      held: {
                        risk: "mayFail" as const,
                        reason:
                          "前の名前を使うプログラムの SQL と関数は、流した瞬間から失敗します。一緒に直してください",
                      },
                      checks: { counts: [], beyond: [] },
                      after: [
                        ...(views.length > 0
                          ? [`${listUses(views)} は動き続けますが、ビューのカラムの名前は前のままです`]
                          : []),
                        ...(triggers.length > 0
                          ? [
                              `${listUses(triggers)} の関数の本文は変わりません。前の名前が書いてあれば、直してください`,
                            ]
                          : []),
                      ],
                    }
                  : {}),
                sql: [
                  m.object === "table"
                    ? `${this.alter(m.from)} RENAME TO ${ident(m.to)};`
                    : `${this.alter(table)} RENAME COLUMN ${ident(m.from)} TO ${ident(m.to)};`,
                ],
              };
        this.add(Phase.Rename, [m.at], step);
      });
    }
  }

  /** 制約とインデックスの名前だけを変える */
  private keyNames(): void {
    const moves: Move[] = [];
    for (const d of this.chosen.values()) {
      const table = d.table as string;
      if (d.field !== "name" || d.object === "table" || d.object === "column" || d.object === "view")
        continue;
      const now = this.a.now.tables.find((t) => t.name === table) as Table;
      const primary = d.object === "primaryKey";
      const from = primary ? (now.primaryKey?.name ?? defaultPrimaryKeyName(table)) : String(d.theirs);
      const to = primary ? (this.tableOf(table).primaryKey?.name ?? defaultPrimaryKeyName(table)) : d.name;
      const relation = d.object === "relation";
      if (relation && this.reattached.has(JSON.stringify([table, from]))) continue;
      moves.push({
        id: d.id,
        object: d.object as Move["object"],
        table,
        from,
        to,
        slots: [
          ...(relation ? [] : [relationSlot("")]),
          ...(d.object === "index" ? [] : [constraintSlot(table, "")]),
        ],
      });
    }
    const { names, constraints } = this.a.facts;
    const isUsed = (name: string) => names.has(name) || [...constraints.values()].some((s) => s.has(name));
    inOrder(moves, isUsed).forEach((m, i) => {
      const d = this.chosen.get(m.id) as Difference;
      const sql =
        m.object === "index"
          ? `ALTER INDEX ${this.qualify(m.from)} RENAME TO ${ident(m.to)};`
          : `${this.alter(m.table)} RENAME CONSTRAINT ${ident(m.from)} TO ${ident(m.to)};`;
      this.add(Phase.RenameKey, [i], this.step(d, [sql]));
    });
  }

  // ---- テーブルとカラム ----

  private table(d: Difference): void {
    if (d.op === "add") {
      this.add(
        Phase.DropTable,
        [d.name],
        this.step(d, [`DROP TABLE ${this.qualify(d.name)};`], {}, () =>
          this.checker.rows(d.name, "消える行の数"),
        ),
      );
      return;
    }
    const t = this.tableOf(d.name);
    const indexes = (t.indexes ?? []).map((i) => createIndex(t, i, this.qualify));
    const sql = [
      createTable(this.known, t, this.qualify, (c) => this.sequenceFor(t.name, c)),
      ...comments(t, this.qualify),
      ...indexes,
    ];
    this.add(Phase.Table, [d.name], this.step(d, sql));
  }

  /** PostgreSQL が決める採番の名前が、この SQL で作るほかの名前とぶつかるなら、別の名前を書く */
  private sequenceFor(table: string, c: Column): string | undefined {
    if (c.identity === undefined) return undefined;
    const { names } = this.a.facts;
    const made = this.madeNames();
    if (!made.has(sequenceName(table, c.name, (n) => names.has(n)))) return undefined;
    return this.qualify(sequenceName(table, c.name, (n) => names.has(n) || made.has(n)));
  }
  private made: ReadonlySet<string> | undefined;
  private madeNames(): ReadonlySet<string> {
    this.made ??= new Set(
      this.a.included.flatMap((d) => {
        if (d.op === "add" || d.object === "relation" || d.object === "column") return [];
        if (d.object === "table") return d.op === "remove" ? namesIn(d.mine as Table) : [];
        if (d.object !== "primaryKey") return [d.name];
        const t = this.tableOf(d.table as string);
        return [t.primaryKey?.name ?? defaultPrimaryKeyName(t.name)];
      }),
    );
    return this.made;
  }

  private column(d: Difference, rank: readonly (string | number)[]): void {
    const { a, checker } = this;
    const table = d.table as string;
    const alter = this.alter(table);
    if (d.op === "add") {
      const generated = a.judge.hasNote("generated", table, d.name);
      const step = this.step(d, [`${alter} DROP COLUMN ${ident(d.name)};`], {}, () =>
        checker.lostValues(table, d.name),
      );
      // 生成列が使うカラムは、生成列より先には消せない
      this.add(Phase.DropColumn, [table, generated ? 0 : 1, 0, d.name], step);
      return;
    }
    const t = this.tableOf(table);
    const c = t.columns.find((x) => x.name === d.name) as Column;
    const column = `${alter} ALTER COLUMN ${ident(c.name)}`;
    if (d.op === "remove") {
      const described = comments(
        { ...t, logicalName: undefined, comment: undefined, columns: [c] },
        this.qualify,
      );
      const line = columnLine(this.known, c, this.sequenceFor(table, c));
      const isFilled =
        c.identity !== undefined || c.default !== undefined || isSerial(resolveType(this.known, c));
      const step = this.step(d, [`${alter} ADD COLUMN ${line};`, ...described], {}, () =>
        checker.newColumn(table, c),
      );
      if (step.held && isFilled) {
        step.time = "表の全部の行を書き直すことがあります。終わるまで、この表は読み書きできません";
        step.slow = true;
      }
      this.add(Phase.Column, rank, step);
      return;
    }
    if (d.field === "notNull") {
      if (d.mine !== true) {
        this.add(Phase.Column, rank, this.step(d, [`${column} DROP NOT NULL;`]));
        return;
      }
      const step = this.step(d, [`${column} SET NOT NULL;`], { time: COLUMN_WAIT, slow: true }, () =>
        checker.notNull(table, c.name),
      );
      this.add(Phase.Column, rank, step);
      return;
    }
    if (d.field === "identity") {
      this.identity(d, c, rank);
      return;
    }
    if (d.field === "default") {
      const sql = c.default === undefined ? `${column} DROP DEFAULT;` : `${column} SET DEFAULT ${c.default};`;
      // 型の変更で先に外したなら、外すほうは要らない
      const unusual = (): Checks => ({
        counts: [],
        beyond: [
          "デフォルトが型に合わないと、流すときか、次の INSERT で失敗します。件数では確かめられません",
        ],
      });
      const step = this.step(d, [sql], {}, c.default === undefined ? undefined : unusual);
      this.add(Phase.Column, rank, step);
      return;
    }
    this.type(d, c, rank);
  }

  private identity(d: Difference, c: Column, rank: readonly (string | number)[]): void {
    const table = d.table as string;
    const column = `${this.alter(table)} ALTER COLUMN ${ident(c.name)}`;
    if (c.identity === undefined) {
      const text = "行の数では確かめられません。値を書かない INSERT がないかを、プログラムで確かめてください";
      const step = this.step(d, [`${column} DROP IDENTITY;`], {}, () => ({ counts: [], beyond: [text] }));
      this.add(Phase.Column, rank, step);
      return;
    }
    const kind = c.identity === "always" ? "ALWAYS" : "BY DEFAULT";
    if (d.theirs !== undefined) {
      const text =
        "行の数では確かめられません。採番のカラムに値を書く INSERT がないかを、プログラムで確かめてください";
      const step = this.step(d, [`${column} SET GENERATED ${kind};`], {}, () => ({
        counts: [],
        beyond: [text],
      }));
      this.add(Phase.Column, rank, step);
      return;
    }
    const name = this.sequenceFor(table, c);
    const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;
    // 空の表と、0 以下の値だけの表では、1 から始める
    const start = [
      `SELECT pg_catalog.setval(pg_catalog.pg_get_serial_sequence(${literal(this.qualify(table))}, ${literal(c.name)}),`,
      `    greatest(coalesce(max(${ident(c.name)})::numeric, 0), 0)::bigint + 1, false)`,
      `  FROM ${this.qualify(table)};`,
    ].join("\n");
    const sql = [
      `${column} ADD GENERATED ${kind} AS IDENTITY${name === undefined ? "" : ` (SEQUENCE NAME ${name})`};`,
      start,
    ];
    this.add(
      Phase.Identity,
      rank,
      this.step(d, sql, {}, () => this.checker.identity(table, c.name)),
    );
  }

  private type(d: Difference, c: Column, rank: readonly (string | number)[]): void {
    const { a } = this;
    const table = d.table as string;
    const column = `${this.alter(table)} ALTER COLUMN ${ident(c.name)}`;
    const [from, to] = [String(d.theirs), String(c.type)];
    const near = [...a.mine.relations, ...a.now.relations].flatMap((r) =>
      [r.child, r.parent].some((e) => e.table === table && e.columns.includes(c.name))
        ? [r.child.table, r.parent.table]
        : [],
    );
    const others = [...new Set(near)].filter((n) => n !== table).map((n) => visible(idName(n)));
    const also = others.length > 0 ? `。外部キーでつながる ${others.join("、")} も止まります` : "";
    const how = widening(from, to);
    const sequence = isSerial(to) ? a.judge.sequenceOf(table, c.name) : undefined;
    const base = isSerial(to) ? referenceType(canonicalType(to)) : to;
    const isUsing = how === undefined && castPath(from, to, a.facts.casts) === "using";
    const old = a.now.tables.find((t) => t.name === table)?.columns.find((x) => x.name === c.name);
    const isReset = isUsing && old?.default !== undefined;
    // デフォルトの違いを含めていなければ、同じものを、新しい型で付け直す
    const isSame = !a.included.some(
      (x) => x.object === "column" && x.table === table && x.name === c.name && x.field === "default",
    );
    const numbered = [...a.facts.owners].find(([, o]) => o.table === table && o.column === c.name)?.[0];
    const step = this.step(
      d,
      [
        ...(isReset ? [`${column} DROP DEFAULT;`] : []),
        `${column} TYPE ${base}${isUsing ? ` USING ${convert(ident(c.name), from, base)}` : ""};`,
        ...(isReset && isSame && c.default !== undefined ? [`${column} SET DEFAULT ${c.default};`] : []),
        ...(sequence === undefined ? [] : [`ALTER SEQUENCE ${sequence} AS ${base};`]),
      ],
      how === "rewrite"
        ? { time: `表の全部の行を書き直します。終わるまで、この表は読み書きできません${also}`, slow: true }
        : how === undefined
          ? {
              time: `表の全部の行を書き直すことがあります。終わるまで、この表は読み書きできません${also}`,
              slow: true,
            }
          : also === ""
            ? {}
            : { time: `外部キーを確かめ直すことがあります${also}`, slow: true },
      () => this.typeChecks(table, c, to, numbered),
    );
    this.add(Phase.Column, rank, step);
  }

  /** 値の数のほかに、そのカラムを使っているものが、新しい型で成り立つかは、件数では分からない */
  private typeChecks(table: string, c: Column, to: string, sequence: string | undefined): Checks {
    const { facts, goal, now, judge } = this.a;
    // 先に消すか、作り直すもの
    const dropped = new Set(
      this.a.included.filter((d) => d.table === table && dropsKey(d)).map((d) => d.name),
    );
    const [before, after] = [now, goal].map((m) => m.tables.find((t) => t.name === table) as Table) as [
      Table,
      Table,
    ];
    const has = (columns: readonly string[]) => columns.includes(c.name);
    const known = new Set(keysOf(before).map((k) => k.name));
    const keys = keysOf(after).filter((k) => has(k.columns) && known.has(k.name) && !dropped.has(k.name));
    const checks = this.checker.type(
      table,
      c.name,
      sequence,
      keys.map((k) => k.columns),
    );

    const users: { kind: string; name: string }[] = judge
      .usesOf(table, c.name)
      .filter((u) => !(u.kind === "インデックス" && dropped.has(u.name)));
    if (!isText(to))
      for (const i of facts.collatedIndexes)
        if (i.table === table && i.column === c.name && !dropped.has(i.name))
          users.push({ kind: "インデックス", name: i.name });
    if (!isSorted(to)) {
      const LABELS = { primaryKey: "主キー", unique: "ユニーク制約", index: "インデックス" };
      for (const k of keys) users.push({ kind: LABELS[k.object], name: k.name });
      for (const i of before.indexes ?? [])
        if (!i.unique && !dropped.has(i.name) && has(i.columns.map((x) => x.name)))
          users.push({ kind: "インデックス", name: i.name });
    }
    const [triggers, others] = [true, false].map((x) =>
      users.filter((u) => (u.kind === "トリガー") === x),
    ) as [typeof users, typeof users];
    const beyond = [...checks.beyond];
    if (others.length > 0)
      beyond.push(
        `${listUses(others)} が、新しい型で使えるかは、件数では確かめられません。使えなければ失敗します。写しの DB で一度流して確かめてください`,
      );
    if (triggers.length > 0)
      beyond.push(
        `${listUses(triggers)} の関数が、新しい型で動くかは、件数では確かめられません。動かなければ、流したあとの書き込みが失敗します`,
      );
    const kept = after.columns.find((x) => x.name === c.name)?.default;
    if (kept !== undefined && !isSerial(to) && !isConstant(kept, to) && !isKnownCall(kept, to))
      beyond.push(
        "デフォルトが、新しい型に入るかは、件数では確かめられません。入らなければ、流したあとの、値を書かない INSERT が失敗します",
      );
    return { ...checks, beyond };
  }

  // ---- キーと外部キー ----

  private key(d: Difference, rank: readonly (string | number)[]): void {
    const { a, checker } = this;
    const table = d.table as string;
    const alter = this.alter(table);
    const now = a.now.tables.find((t) => t.name === table) as Table;
    const primary = d.object === "primaryKey";
    const old = primary ? (now.primaryKey?.name ?? defaultPrimaryKeyName(table)) : d.name;
    const drop =
      d.object === "index" ? `DROP INDEX ${this.qualify(old)};` : `${alter} DROP CONSTRAINT ${ident(old)};`;
    const none = (): Checks => ({ counts: [], beyond: [] });
    if (d.op === "add") {
      this.add(Phase.DropKey, rank, this.step(d, [drop], {}, none));
      return;
    }
    const key = d.mine as PrimaryKey | Unique | Index;
    const names = key.columns.map((c) => (typeof c === "string" ? c : c.name));
    const isIndex = d.object === "index";
    const isUnique = !isIndex || (key as Index).unique === true;
    const list = names.map(ident).join(", ");
    const add = isIndex
      ? createIndex({ name: table }, key as Index, this.qualify)
      : primary
        ? `${alter} ADD ${key.name === undefined ? "" : `CONSTRAINT ${ident(key.name)} `}PRIMARY KEY (${list});`
        : `${alter} ADD CONSTRAINT ${ident(d.name)} UNIQUE (${list});`;
    const also = this.transaction && (this.altered.has(table) || dropsKey(d));
    const time = {
      time: !isIndex
        ? "作り終わるまで、この表は読み書きできません"
        : also
          ? "作り終わるまで、この表に書き込めません。同じトランザクションで表も変えるので、読むこともできません"
          : "作り終わるまで、この表に書き込めません(読むことはできます)",
      slow: true as const,
    };
    const checks = () => (isUnique ? checker.unique(table, names, primary) : checker.long(table, names));
    if (!dropsKey(d)) {
      this.add(Phase.Key, rank, this.step(d, [add], time, checks));
      return;
    }
    this.add(Phase.DropKey, rank, this.step(d, [drop], {}, checks));
    this.add(Phase.Key, rank, { table, title: `${place(d)}: 新しい定義で付け直す`, ...time, sql: [add] });
  }

  private waiting(r: Relation): Partial<Step> {
    const isNew = this.a.included.some(
      (x) => x.object === "table" && x.op === "remove" && x.name === r.parent.table,
    );
    const parent = visible(idName(r.parent.table));
    return isNew
      ? {}
      : {
          time: `${parent} に書き込んでいる処理が終わるのを待ち、その間は ${parent} への書き込みも止まります`,
        };
  }

  private relation(d: Difference, rank: readonly (string | number)[]): void {
    const table = d.table as string;
    const drop = `${this.alter(table)} DROP CONSTRAINT ${ident(d.name)};`;
    if (d.op === "add") {
      this.add(
        Phase.DropRelation,
        rank,
        this.step(d, [drop], {}, () => ({ counts: [], beyond: [] })),
      );
      return;
    }
    const r = d.mine as Relation;
    const add = addForeignKey(r, this.qualify);
    const checks = () => this.checker.orphans(r);
    const held = this.a.verdicts.get(d.id) !== "safe";
    const wait: Partial<Step> = { ...this.waiting(r), ...(held ? { slow: true as const } : {}) };
    if (d.op === "remove") {
      this.add(Phase.Relation, rank, this.step(d, [add], wait, checks));
      return;
    }
    this.add(Phase.DropRelation, rank, this.step(d, [drop], {}, checks));
    this.add(Phase.Relation, rank, {
      table,
      title: `${place(d)}: 新しい定義で付け直す`,
      ...wait,
      sql: [add],
    });
  }

  /** キーや型を変える間だけ外す外部キー */
  private reattach(): void {
    for (const r of this.a.reattached) {
      const table = r.child.table;
      const at = visible(placeOf(table, r.name));
      const drop = `${this.alter(table)} DROP CONSTRAINT ${ident(r.name)};`;
      const renamed = this.a.included.find(
        (d) => d.object === "relation" && d.op === "rename" && d.table === table && d.theirs === r.name,
      );
      this.add(Phase.DropRelation, [table, 1, 0, r.name], {
        table,
        title: `${at}: 外部キーをいったん外す(あとで付け直す)`,
        sql: [drop],
      });
      const next = renamed ? { ...r, name: renamed.name } : r;
      this.add(Phase.Relation, [table, 1, 0, r.name], {
        table,
        ...(renamed ? { difference: renamed } : {}),
        title: `${at}: 外した外部キーを付け直す${renamed ? `。名前は ${visible(idName(renamed.name))} にする` : ""}`,
        ...this.waiting(r),
        slow: true,
        sql: [addForeignKey(next, this.qualify)],
      });
    }
  }
}
