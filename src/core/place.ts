// ファイルの中の場所。JSON Pointer(RFC 6901)と、人が読める名前の組で表す。
export type Path = readonly (string | number)[];

/** 場所の名前。ファイルに名前が書かれていなければ、その項目は入らない */
export interface At {
  table?: string;
  view?: string;
  column?: string;
  domain?: string;
  relation?: string;
  unique?: string;
  index?: string;
}

const child = (value: unknown, key: string | number): unknown =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string | number, unknown>)[key]
    : undefined;
const nameIn = (value: unknown): string | undefined => {
  const name = child(value, "name");
  return typeof name === "string" ? name : undefined;
};

/** 書かれていない項目なら、それを書くはずの、いちばん近い場所にする */
export function existing(raw: unknown, path: Path): Path {
  let value = raw;
  for (const [i, key] of path.entries()) {
    value = child(value, key);
    if (value === undefined) return path.slice(0, i);
  }
  return path;
}

export const pointerOf = (path: Path): string =>
  path.map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/** ファイルの中の並びを、上からたどって名前にする */
export function namesAt(raw: unknown, path: Path): At {
  const at: At = {};
  const [kind, key] = path;
  if (key === undefined) return at;
  const values: unknown[] = [];
  let value = raw;
  for (const step of path) {
    value = child(value, step);
    values.push(value);
  }
  const set = (field: keyof At, name: unknown) => {
    if (typeof name === "string") at[field] = name;
  };
  const [, item, part] = values;
  if (kind === "layout") set("table", key);
  if (kind === "domains") set("domain", nameIn(item));
  if (kind === "relations") {
    set("relation", nameIn(item));
    // 名前は、子のテーブルが違えば重複できるので、いつもテーブルも出す
    const end = path[2] === "parent" ? part : child(item, "child");
    set("table", child(end, "table"));
    if (path[3] === "columns") set("column", values[4]);
  }
  if (kind !== "tables" && kind !== "views") return at;
  set(kind === "tables" ? "table" : "view", nameIn(item));
  const field = path[2];
  if (field === "columns") set("column", nameIn(values[3]));
  if (field === "clusterBy") set("column", values[3]);
  if (field === "primaryKey" && path[3] === "columns") set("column", values[4]);
  if (field === "uniques" || field === "indexes") {
    set(field === "uniques" ? "unique" : "index", nameIn(values[3]));
    // ユニーク制約のカラムは名前だけ、インデックスのカラムは並び順との組
    if (path[4] === "columns") set("column", field === "uniques" ? values[5] : nameIn(values[5]));
  }
  return at;
}
