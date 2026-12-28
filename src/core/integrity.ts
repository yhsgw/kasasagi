// 名前の重複と、存在しない相手への参照の検査。画面でも使うので、Zod には頼らない。
import { type Message, message, type Text } from "../i18n/message.ts";
import { MATERIALIZED_ONLY, type Model, PLAIN_ONLY, relationKey, type View } from "./model.ts";

export interface FileIssue {
  /** 問題のある場所。例: tables[3](orders).columns[0] */
  path: Text;
  message: Text;
}

function duplicates(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const n of names) (seen.has(n) ? dup : seen).add(n);
  return [...dup];
}

/** 名前の重複と、存在しない相手への参照を調べる */
export function integrityIssues(model: Model): FileIssue[] {
  const issues: FileIssue[] = [];
  const add = (path: Text, message: Message) => issues.push({ path, message });
  const domains = new Set(model.domains.map((d) => d.name));
  const columnsOf = new Map(model.tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));

  for (const n of duplicates(model.domains.map((d) => d.name)))
    add("domains", message("file.duplicateDomain", { name: n }));
  for (const n of duplicates(model.tables.map((t) => t.name)))
    add("tables", message("file.duplicateTable", { name: n }));

  for (const t of model.tables) {
    const known = columnsOf.get(t.name) as Set<string>;
    const checkColumns = (path: Text, names: readonly string[]) => {
      for (const n of names) if (!known.has(n)) add(path, message("edit.noColumn", { name: n }));
      for (const n of duplicates(names)) add(path, message("file.columnTwice", { name: n }));
    };
    for (const n of duplicates(t.columns.map((c) => c.name)))
      add(t.name, message("file.duplicateColumn", { name: n }));
    for (const c of t.columns) {
      const path = `${t.name}.${c.name}`;
      if ((c.type === undefined) === (c.domain === undefined)) {
        add(path, message("file.typeOrDomain"));
      }
      if (c.domain !== undefined && !domains.has(c.domain))
        add(path, message("edit.noDomain", { name: c.domain }));
    }
    if (t.primaryKey) checkColumns(message("at.primaryKey", { table: t.name }), t.primaryKey.columns);
    if (t.clusterBy) checkColumns(message("at.clusterBy", { table: t.name }), t.clusterBy);
    for (const u of t.uniques ?? [])
      checkColumns(message("at.unique", { table: t.name, name: u.name }), u.columns);
    for (const i of t.indexes ?? []) {
      checkColumns(
        message("at.index", { table: t.name, name: i.name }),
        i.columns.map((c) => c.name),
      );
    }
  }

  const names = new Set(columnsOf.keys());
  for (const v of model.views) {
    if (names.has(v.name)) add("views", message("file.duplicateItem", { name: v.name }));
    names.add(v.name);
    checkView(v, add);
  }

  const relationKeys = new Set<string>();
  for (const r of model.relations) {
    const path = message("at.relationship", { name: r.name });
    const key = relationKey(r);
    if (relationKeys.has(key)) add(path, message("file.duplicateRelationship", { table: r.child.table }));
    relationKeys.add(key);
    for (const end of [r.parent, r.child]) {
      const known = columnsOf.get(end.table);
      if (!known) {
        add(path, message("edit.noTable", { name: end.table }));
        continue;
      }
      for (const n of end.columns)
        if (!known.has(n)) add(path, message("edit.noColumn", { name: `${end.table}.${n}` }));
      for (const n of duplicates(end.columns))
        add(path, message("file.columnTwice", { name: `${end.table}.${n}` }));
    }
    if (r.parent.columns.length !== r.child.columns.length) add(path, message("file.columnCounts"));
  }

  for (const n of Object.keys(model.layout))
    if (!names.has(n)) add("layout", message("edit.noTable", { name: n }));
  return issues;
}

function checkView(v: View, add: (path: Text, message: Message) => void): void {
  const known = new Set(v.columns.map((c) => c.name));
  for (const n of duplicates(v.columns.map((c) => c.name)))
    add(v.name, message("file.duplicateColumn", { name: n }));
  const wrong = v.materialized ? PLAIN_ONLY : MATERIALIZED_ONLY;
  for (const field of wrong) {
    if (v[field] === undefined) continue;
    add(v.name, message(v.materialized ? "file.onlyPlain" : "file.onlyMaterialized", { field }));
  }
  const checkColumns = (path: Text, names: readonly string[]) => {
    for (const n of names) if (!known.has(n)) add(path, message("edit.noColumn", { name: n }));
    for (const n of duplicates(names)) add(path, message("file.columnTwice", { name: n }));
  };
  if (v.clusterBy) checkColumns(message("at.clusterBy", { table: v.name }), v.clusterBy);
  for (const i of v.indexes ?? []) {
    checkColumns(
      message("at.index", { table: v.name, name: i.name }),
      i.columns.map((c) => c.name),
    );
  }
}
