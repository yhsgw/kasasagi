// 名前の重複と、存在しない相手への参照の検査。画面でも使うので、Zod には頼らない。
import { type Message, message, type Text } from "../i18n/message.ts";
import { type IssueCode, issueCode } from "./issue-codes.ts";
import type { TextPosition } from "./json-position.ts";
import { MATERIALIZED_ONLY, type Model, PLAIN_ONLY, relationKey, type Table, type View } from "./model.ts";
import type { Path } from "./place.ts";

export interface FileIssue {
  /** 問題のある場所。例: tables[3](orders).columns[0] */
  path: Text;
  message: Text;
}

/** 公開する符号と、ファイルの中の場所も持つ誤り。書かれていない項目の場所は、書くはずのところを指す */
export interface FoundFileIssue extends FileIssue {
  code: IssueCode;
  /** 1 つに決まらなければ省く */
  place?: Path;
  position?: TextPosition;
  /** 知らない項目のとき、そこで使える項目の名前 */
  allowed?: string[];
}
type AddAt = (path: Text, message: Message, place: Path) => void;

/** 重複している名前と、2 つ目の場所 */
function duplicates(names: readonly string[]): [name: string, index: number][] {
  const seen = new Set<string>();
  const dup = new Map<string, number>();
  names.forEach((n, i) => {
    if (seen.has(n) && !dup.has(n)) dup.set(n, i);
    seen.add(n);
  });
  return [...dup];
}

/** カラムの名前の並びにある、存在しないものと、重複しているもの。to は、文に出す書き方と場所にする */
function checkColumns(
  known: ReadonlySet<string>,
  names: readonly string[],
  [path, add]: [Text, AddAt],
  to: (name: string, index: number) => [name: string, place: Path],
): void {
  names.forEach((n, i) => {
    const [name, place] = to(n, i);
    if (!known.has(n)) add(path, message("edit.noColumn", { name }), place);
  });
  for (const [n, i] of duplicates(names)) {
    const [name, place] = to(n, i);
    add(path, message("file.columnTwice", { name }), place);
  }
}

/** 名前の重複と、存在しない相手への参照を調べる */
export function integrityIssues(model: Model): FoundFileIssue[] {
  const issues: FoundFileIssue[] = [];
  const add: AddAt = (path, message, place) =>
    issues.push({ path, message, code: issueCode(message), place });
  const domains = new Set(model.domains.map((d) => d.name));
  const columnsOf = new Map(model.tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));

  for (const [n, i] of duplicates(model.domains.map((d) => d.name)))
    add("domains", message("file.duplicateDomain", { name: n }), ["domains", i, "name"]);
  for (const [n, i] of duplicates(model.tables.map((t) => t.name)))
    add("tables", message("file.duplicateTable", { name: n }), ["tables", i, "name"]);

  for (const [at, t] of model.tables.entries()) {
    const known = columnsOf.get(t.name) as Set<string>;
    const check = (path: Text, names: readonly string[], ...place: Path) =>
      checkColumns(known, names, [path, add], (n, i) => [n, ["tables", at, ...place, i]]);
    for (const [n, i] of duplicates(t.columns.map((c) => c.name)))
      add(t.name, message("file.duplicateColumn", { name: n }), ["tables", at, "columns", i, "name"]);
    for (const [i, c] of t.columns.entries()) {
      const path = `${t.name}.${c.name}`;
      const place = ["tables", at, "columns", i];
      if ((c.type === undefined) === (c.domain === undefined)) {
        add(path, message("file.typeOrDomain"), place);
      }
      if (c.domain !== undefined && !domains.has(c.domain))
        add(path, message("edit.noDomain", { name: c.domain }), [...place, "domain"]);
    }
    if (t.primaryKey)
      check(message("at.primaryKey", { table: t.name }), t.primaryKey.columns, "primaryKey", "columns");
    if (t.clusterBy) check(message("at.clusterBy", { table: t.name }), t.clusterBy, "clusterBy");
    for (const [i, u] of (t.uniques ?? []).entries())
      check(message("at.unique", { table: t.name, name: u.name }), u.columns, "uniques", i, "columns");
    checkIndexes(t, known, ["tables", at], add);
  }

  const names = new Set(columnsOf.keys());
  for (const [i, v] of model.views.entries()) {
    if (names.has(v.name))
      add("views", message("file.duplicateItem", { name: v.name }), ["views", i, "name"]);
    names.add(v.name);
    checkView(v, ["views", i], add);
  }

  const relationKeys = new Set<string>();
  for (const [at, r] of model.relations.entries()) {
    const path = message("at.relationship", { name: r.name });
    const key = relationKey(r);
    if (relationKeys.has(key))
      add(path, message("file.duplicateRelationship", { table: r.child.table }), [
        ...["relations", at, "name"],
      ]);
    relationKeys.add(key);
    for (const side of ["parent", "child"] as const) {
      const end = r[side];
      const place = ["relations", at, side];
      const known = columnsOf.get(end.table);
      if (!known) {
        add(path, message("edit.noTable", { name: end.table }), [...place, "table"]);
        continue;
      }
      checkColumns(known, end.columns, [path, add], (n, i) => [
        `${end.table}.${n}`,
        [...place, "columns", i],
      ]);
    }
    if (r.parent.columns.length !== r.child.columns.length)
      add(path, message("file.columnCounts"), ["relations", at]);
  }

  for (const n of Object.keys(model.layout))
    if (!names.has(n)) add("layout", message("edit.noTable", { name: n }), ["layout", n]);
  return issues;
}

function checkIndexes(t: Table | View, known: ReadonlySet<string>, at: Path, add: AddAt): void {
  for (const [i, index] of (t.indexes ?? []).entries()) {
    const names = index.columns.map((c) => c.name);
    const path = message("at.index", { table: t.name, name: index.name });
    checkColumns(known, names, [path, add], (n, c) => [n, [...at, "indexes", i, "columns", c, "name"]]);
  }
}

function checkView(v: View, at: Path, add: AddAt): void {
  const known = new Set(v.columns.map((c) => c.name));
  for (const [n, i] of duplicates(v.columns.map((c) => c.name)))
    add(v.name, message("file.duplicateColumn", { name: n }), [...at, "columns", i, "name"]);
  const wrong = v.materialized ? PLAIN_ONLY : MATERIALIZED_ONLY;
  for (const field of wrong) {
    if (v[field] === undefined) continue;
    add(v.name, message(v.materialized ? "file.onlyPlain" : "file.onlyMaterialized", { field }), [
      ...at,
      field,
    ]);
  }
  if (v.clusterBy) {
    const path = message("at.clusterBy", { table: v.name });
    checkColumns(known, v.clusterBy, [path, add], (n, i) => [n, [...at, "clusterBy", i]]);
  }
  checkIndexes(v, known, at, add);
}
