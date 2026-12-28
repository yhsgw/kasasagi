// 変更用の SQL を作るために、DB から読む事実。モデルにも、取り込みの知らせにも出ないものを含む。

import type { NoteCode } from "../dialects/notes.ts";

/** カラムを使っているもの。型を変えると、失敗するか、定義が変わる */
export interface Use {
  table: string;
  /** undefined は、どのカラムを使うかが分からないもの */
  column?: string;
  kind: UseKind;
  name: string;
}

/** 取り込みの知らせと同じものは、同じ名前にする */
export type UseKind =
  | Extract<
      NoteCode,
      "view" | "rule" | "trigger" | "policy" | "check" | "exclusion" | "foreignKey" | "index" | "statistics"
    >
  | "generatedColumn"
  | "function"
  | "publication"
  | "otherDefinition";

/** テーブル、カラム、キーを消したときに、影響を受けるもの */
export interface Fallout {
  table: string;
  /** カラムを消すとき */
  column?: string;
  /** 主キー、ユニーク制約、インデックスを消すとき */
  key?: string;
  /** goes は黙って一緒に消えるもの、blocks は残っていると消せないもの */
  fate: "goes" | "blocks";
  kind: UseKind | "table" | "sequence" | "default";
  name: string;
  /** blocks のものが属するテーブル。同じスキーマにあるときだけ */
  owner?: string;
}

/** ほかのテーブルと結び付いている理由 */
export type Link = "partition" | "inheritance" | "typed" | "rowType";

/** 名前の持ち主。持ち主を消すと、名前も空く */
export interface Owner {
  table: string;
  /** カラムの採番 */
  column?: string;
}

export interface Facts {
  /** スキーマの中で使われている名前。テーブル、ビュー、インデックス、シーケンス、型 */
  names: ReadonlySet<string>;
  /** ほかのテーブルと結び付いたテーブルと、その理由 */
  linked: ReadonlyMap<string, Link>;
  /** レプリケーションで行を見分けるのに、インデックスを使うテーブル */
  replicaIndex: ReadonlySet<string>;
  /** 外部キーから参照できない、延期できるキーなどの名前。テーブルごと */
  unusableKeys: ReadonlyMap<string, ReadonlySet<string>>;
  /** 普通のテーブルからは参照できない、UNLOGGED のテーブル */
  unlogged: ReadonlySet<string>;
  /** 違う文字を同じとみなす照合順序のカラム。テーブルごと。参照する側と照合順序が違うと、新しい版は断る */
  looseCollations: ReadonlyMap<string, ReadonlySet<string>>;
  uses: readonly Use[];
  /** カラムと違う照合順序を指定したインデックス。文字でない型に変えると、作り直せない */
  collatedIndexes: readonly { table: string; column: string; name: string }[];
  /** serial のカラムの採番。SQL にそのまま書ける、スキーマつきの名前 */
  sequences: readonly { table: string; column: string; sequence: string }[];
  fallout: readonly Fallout[];
  /** テーブルのインデックスと、カラムの採番の、名前と持ち主 */
  owners: ReadonlyMap<string, Owner>;
  /** テーブルごとの、すべての制約の名前。CHECK 制約や、新しい版の必須の制約も含む */
  constraints: ReadonlyMap<string, ReadonlySet<string>>;
  /** 外部キーが使っている、参照先のキーの名前 */
  references: readonly { child: string; name: string; parent: string; key: string }[];
  /** 権限を付けてあるテーブルとカラム */
  privileges: readonly { table: string; column?: string }[];
  /** 行レベルセキュリティのあるテーブル。数えても、見えない行がある */
  rowSecurity: ReadonlySet<string>;
  /** 型の変換。i は自動、a は代入のとき、e は書いたときだけできるもの。鍵は castKey で作る */
  casts: ReadonlyMap<string, "i" | "a" | "e">;
}

export const castKey = (from: string, to: string): string => JSON.stringify([from, to]);

/** テーブルとカラムの新しい名前 */
export interface NewNames {
  table(old: string): string;
  /** table は、古い名前 */
  column(table: string, old: string): string;
}

/** 改名したあとの名前で書いた事実にする */
export function renameFacts(f: Facts, to: NewNames): Facts {
  const { table } = to;
  const set = (s: ReadonlySet<string>) => new Set([...s].map(table));
  const byTable = <T>(m: ReadonlyMap<string, T>) => new Map([...m].map(([t, v]) => [table(t), v] as const));
  const at = <T extends { table: string; column?: string }>(x: T): T => ({
    ...x,
    table: table(x.table),
    ...(x.column === undefined ? {} : { column: to.column(x.table, x.column) }),
  });
  return {
    ...f,
    names: set(f.names),
    linked: byTable(f.linked),
    replicaIndex: set(f.replicaIndex),
    unusableKeys: byTable(f.unusableKeys),
    unlogged: set(f.unlogged),
    looseCollations: new Map(
      [...f.looseCollations].map(([t, cs]) => [table(t), new Set([...cs].map((c) => to.column(t, c)))]),
    ),
    // 生成列は、名前もカラムの名前
    uses: f.uses.map((u) => ({
      ...at(u),
      ...(u.kind === "generatedColumn" ? { name: to.column(u.table, u.name) } : {}),
    })),
    collatedIndexes: f.collatedIndexes.map(at),
    sequences: f.sequences.map(at),
    fallout: f.fallout.map((x) => ({
      ...at(x),
      ...(x.owner === undefined ? {} : { owner: table(x.owner) }),
      ...(x.owner !== undefined && (x.kind === "generatedColumn" || x.kind === "default")
        ? { name: to.column(x.owner, x.name) }
        : {}),
      ...(x.kind === "table" ? { name: table(x.name) } : {}),
    })),
    owners: new Map([...f.owners].map(([name, o]) => [name, at(o)])),
    constraints: byTable(f.constraints),
    references: f.references.map((r) => ({ ...r, child: table(r.child), parent: table(r.parent) })),
    privileges: f.privileges.map(at),
    rowSecurity: set(f.rowSecurity),
  };
}
