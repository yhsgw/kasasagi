// 危険な変更を流す前に、人が確かめる SELECT 文。kasasagi は流さない。
// どの文も、0 件なら、その変更は失敗せず、値も変わらない。そう言えないときは、言えない理由を書く。
import { type Message, message } from "../../i18n/message.ts";
import { idName } from "../compare/diff.ts";
import { visible } from "../compare/safe-text.ts";
import { ident } from "../dialects/postgresql/ddl.ts";
import { isSerial } from "../dialects/postgresql/types.ts";
import type { Column, Relation, Table } from "../model.ts";
import { convert, lossOf, parsed } from "./convert.ts";
import { isConstant, isKnownCall, isSorted, keySize, MAX_KEY, widening } from "./values.ts";

export interface Check {
  /** 何を数えているか */
  text: Message;
  sql: string;
}
export interface Checks {
  counts: Check[];
  /** 件数では確かめられないこと */
  beyond: Message[];
  /** どの行でも、失敗せず、値も変わらない */
  fine?: true;
}

/** 流す前と、流した後のテーブルを引く */
export interface Sources {
  schema: string;
  /** モデルの名前で引いた、流す前の名前とカラム。新しいテーブルなら undefined */
  before(
    table: string,
  ): { name: string; column(name: string): { name: string; type: string } | undefined } | undefined;
  /** 流した後の形 */
  after(table: string): Table;
  type(c: Column): string;
  /** 照合順序を指定したカラムか */
  collated(table: string, column: string): boolean;
  /** 違う文字を同じとみなす照合順序のカラムか */
  loose(table: string, column: string): boolean;
  /** 生成列か */
  generated(table: string, column: string): boolean;
}

/** コメントの 1 行に書ける識別子。改行などは番号で書く */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
export function lineIdent(name: string): string {
  if (visible(name) === name) return ident(name);
  const text = name
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '""')
    .replace(HIDDEN, (c) => `\\+${(c.codePointAt(0) as number).toString(16).padStart(6, "0")}`);
  return `U&"${text}"`;
}

/** 流した後の、カラムの値 */
type Value =
  | { kind: "expression"; sql: string; type: string; constant?: true; converted?: true }
  /** 行ごとに必ず違う番号 */
  | { kind: "numbered" }
  | { kind: "unknown" };

export class Checker {
  private readonly from: Sources;
  constructor(from: Sources) {
    this.from = from;
  }

  private tableName(table: string): string {
    const before = this.from.before(table);
    return `${lineIdent(this.from.schema)}.${lineIdent(before?.name ?? table)}`;
  }
  private select(text: Message, table: string, where?: string): Check {
    return { text, sql: `SELECT count(*) FROM ${this.tableName(table)}${where ? ` WHERE ${where}` : ""};` };
  }
  private readonly nothing: Checks = { counts: [], beyond: [] };
  /** 型も一緒に変えるカラムは、変えた値で数える。変えられない値があると、数える文が失敗する */
  private noted(checks: Checks, values: readonly Value[]): Checks {
    if (checks.counts.length === 0 || !values.some((v) => v.kind === "expression" && v.converted))
      return checks;
    return { ...checks, beyond: [...checks.beyond, message("beyond.convertedFirst")] };
  }

  /** 流した後の値を、流す前のカラムで書く */
  private value(table: string, column: string, alias = ""): Value {
    const old = this.from.before(table)?.column(column);
    const c = this.from.after(table).columns.find((x) => x.name === column) as Column;
    const type = this.from.type(c);
    if (old) {
      const x = `${alias}${lineIdent(old.name)}`;
      const same = old.type === type || widening(old.type, type) !== undefined;
      return {
        kind: "expression",
        sql: same ? x : convert(x, old.type, type),
        type,
        ...(same ? {} : { converted: true }),
      };
    }
    if (c.identity !== undefined || isSerial(type)) return { kind: "numbered" };
    if (c.default === undefined)
      return { kind: "expression", sql: `CAST(NULL AS ${type})`, type, constant: true };
    if (!isConstant(c.default, type) || visible(c.default) !== c.default) return { kind: "unknown" };
    return { kind: "expression", sql: `CAST(${c.default} AS ${type})`, type, constant: true };
  }

  rows(table: string, text: Message): Checks {
    return { counts: [this.select(text, table)], beyond: [] };
  }
  lostValues(table: string, column: string): Checks {
    const old = this.from.before(table)?.column(column);
    if (!old) return this.nothing;
    return {
      counts: [this.select(message("count.lostValues"), table, `${lineIdent(old.name)} IS NOT NULL`)],
      beyond: [],
    };
  }

  newColumn(table: string, c: Column): Checks {
    const type = this.from.type(c);
    if (c.identity !== undefined || isSerial(type)) return this.rows(table, message("count.numbered"));
    if (c.default === undefined) return this.rows(table, message("count.failingRows"));
    if (isConstant(c.default, type)) return this.nothing;
    if (isKnownCall(c.default, type)) return this.rows(table, message("count.filled"));
    return {
      counts: [],
      beyond: [message("beyond.defaultType")],
    };
  }

  notNull(table: string, column: string): Checks {
    const old = this.from.before(table)?.column(column);
    if (!old) return this.nothing;
    return {
      counts: [this.select(message("count.empty"), table, `${lineIdent(old.name)} IS NULL`)],
      beyond: [],
    };
  }

  /**
   * sequence は、自動採番のカラムが使っているシーケンスの名前。
   * keys は、型を変えたあとも残るユニークなキー。違う文字が、同じ数になることがある
   */
  type(table: string, column: string, sequence?: string, keys: readonly (readonly string[])[] = []): Checks {
    const old = this.from.before(table)?.column(column);
    if (!old) return this.nothing;
    const to = this.from.type(this.from.after(table).columns.find((x) => x.name === column) as Column);
    const loss = lossOf(lineIdent(old.name), old.type, to);
    const counts =
      loss.where === true ? [] : [this.select(loss.inexact ?? message("count.changed"), table, loss.where)];
    const limit = { smallint: "32767", integer: "2147483647" }[parsed(to).base];
    if (sequence !== undefined && limit !== undefined)
      counts.push({
        text: message("count.sequence"),
        sql: `SELECT count(*) FROM ${lineIdent(this.from.schema)}.${lineIdent(sequence)} WHERE last_value > ${limit};`,
      });
    if (parsed(old.type).base !== parsed(to).base && parsed(to).base === "numeric")
      for (const key of keys) {
        const values = key.map((c) => this.value(table, c));
        const same = this.duplicates(table, values);
        if (same) counts.push({ ...same, text: message("count.newDuplicates") });
      }
    const checks: Checks = { counts, beyond: [], ...(counts.length === 0 ? { fine: true as const } : {}) };
    return counts.length > 1 ? this.noted(checks, [this.value(table, column)]) : checks;
  }

  /** 採番は、今の最大の値の次から始める。上限の値があると、次の番号がない */
  identity(table: string, column: string): Checks {
    const old = this.from.before(table)?.column(column);
    const to = this.from.type(this.from.after(table).columns.find((x) => x.name === column) as Column);
    const most = { smallint: "32767", integer: "2147483647", bigint: "9223372036854775807" }[parsed(to).base];
    const v = this.value(table, column);
    if (!old || most === undefined || v.kind !== "expression") return this.nothing;
    const text = message("count.highest");
    return this.noted({ counts: [this.select(text, table, `${v.sql} = ${most}`)], beyond: [] }, [v]);
  }

  /** 主キー、ユニーク制約、ユニークインデックス */
  unique(table: string, columns: readonly string[], primary: boolean): Checks {
    if (!this.from.before(table)) return this.nothing;
    const values = columns.map((c) => this.value(table, c));
    const found = values.flatMap((v) => (v.kind === "expression" ? [v] : []));
    const counts: Check[] = [];
    const beyond = this.unusable(table, columns);
    if (primary) {
      const empty = found.map((v) => `${v.sql} IS NULL`);
      if (empty.length > 0) counts.push(this.select(message("count.empty"), table, empty.join(" OR ")));
    }
    if (values.some((v) => v.kind === "unknown")) beyond.push(message("beyond.newValues"));
    const same = this.duplicates(table, values);
    if (same) counts.push(same);
    const long = this.lengths(table, columns);
    return this.noted({ counts: [...counts, ...long.counts], beyond: [...beyond, ...long.beyond] }, values);
  }

  private duplicates(table: string, values: readonly Value[]): Check | undefined {
    if (values.some((v) => v.kind !== "expression")) return undefined;
    const found = values.flatMap((v) => (v.kind === "expression" ? [v] : []));
    // 空の値を含む組は、重なっているとみなされない
    const where = found.map((v) => `${v.sql} IS NOT NULL`).join(" AND ");
    const keys = found.filter((v) => !v.constant).map((v) => v.sql);
    return {
      text: message("count.duplicates"),
      sql: `SELECT count(*) FROM (SELECT 1 FROM ${this.tableName(table)} WHERE ${where}${keys.length > 0 ? ` GROUP BY ${keys.join(", ")}` : ""} HAVING count(*) > 1) AS d;`,
    };
  }

  /** 値に関係なく、キーやインデックスに使えないかもしれないカラム */
  private unusable(table: string, columns: readonly string[]): Message[] {
    const beyond: Message[] = [];
    for (const name of columns) {
      const c = this.from.after(table).columns.find((x) => x.name === name) as Column;
      const type = this.from.type(c);
      if (!isSorted(type)) beyond.push(message("beyond.keyType", { name: idName(name), type }));
      if (this.from.generated(table, name))
        beyond.push(message("beyond.keyGenerated", { name: idName(name) }));
    }
    return beyond;
  }

  /** インデックスに入らない、長い値 */
  long(table: string, columns: readonly string[]): Checks {
    const found = this.lengths(table, columns);
    return this.noted(
      { ...found, beyond: [...this.unusable(table, columns), ...found.beyond] },
      columns.map((c) => this.value(table, c)),
    );
  }
  private lengths(table: string, columns: readonly string[]): Checks {
    if (!this.from.before(table)) return this.nothing;
    let fixed = 0;
    const sizes: string[] = [];
    let unknown = false;
    for (const c of columns) {
      const v = this.value(table, c);
      if (v.kind !== "expression") continue;
      const size = keySize(v.type);
      if (size !== undefined) fixed += size;
      else if (["text", "varchar", "bytea"].includes(parsed(v.type).base) && !parsed(v.type).array)
        sizes.push(`coalesce(octet_length(${v.sql}), 0)`);
      else unknown = true;
    }
    if (unknown)
      return {
        counts: [],
        beyond: [message("beyond.long")],
      };
    if (sizes.length === 0 && fixed <= MAX_KEY) return this.nothing;
    if (sizes.length === 0) return { counts: [], beyond: [message("beyond.longColumns")] };
    return {
      counts: [this.select(message("count.long"), table, `${sizes.join(" + ")} > ${MAX_KEY - fixed}`)],
      beyond: [],
    };
  }

  /** 外部キー。複合のときは、1 つでも空の値があれば、親がなくてよい */
  orphans(r: Relation): Checks {
    const child = this.from.before(r.child.table);
    if (!child) return this.nothing;
    const values = r.child.columns.map((c) => this.value(r.child.table, c, "c."));
    const parent = this.from.before(r.parent.table);
    const parents = r.parent.columns.map((c) =>
      parent ? this.value(r.parent.table, c, "p.") : ({ kind: "unknown" } as const),
    );
    const own = values.flatMap((v) => (v.kind === "expression" ? [v.sql] : []));
    const beyond = r.child.columns.flatMap((c) => [
      ...(this.from.loose(r.child.table, c) ? [message("beyond.looseCollation", { name: idName(c) })] : []),
      ...(this.from.generated(r.child.table, c)
        ? [message("beyond.generatedReference", { name: idName(c) })]
        : []),
    ]);
    if (own.length < values.length || (parent && parents.some((p) => p.kind !== "expression")))
      return {
        counts: [],
        beyond: [...beyond, message("beyond.newParents")],
      };
    const filled = own.map((x) => `${x} IS NOT NULL`).join(" AND ");
    const pairs = parents.map((p, i) => {
      const [a, b] = [r.parent.columns[i] as string, r.child.columns[i] as string];
      // 両側の照合順序が違うと、そのままでは比べられない。外部キーは、文字がすべて同じかで決まる
      const apart = this.from.collated(r.parent.table, a) || this.from.collated(r.child.table, b);
      return `${p.kind === "expression" ? p.sql : ""} = ${own[i]}${apart ? ' COLLATE "C"' : ""}`;
    });
    const missing = parent
      ? ` AND NOT EXISTS (SELECT 1 FROM ${this.tableName(r.parent.table)} AS p WHERE ${pairs.join(" AND ")})`
      : "";
    const checks = {
      counts: [
        {
          text: message(parent ? "count.orphans" : "count.orphansNew"),
          sql: `SELECT count(*) FROM ${this.tableName(r.child.table)} AS c WHERE ${filled}${missing};`,
        },
      ],
      beyond,
    };
    return this.noted(checks, [...values, ...parents]);
  }
}
