// 名前とコメントから、テーブルとカラムを探す。
import { itemsOf, type Model, type ViewKind, viewKind } from "./model.ts";

export interface Hit {
  /** テーブルかビューの名前 */
  table: string;
  /** ビューのとき、その種類 */
  kind?: ViewKind | undefined;
  /** なければ、テーブルそのもの */
  column?: string | undefined;
  logicalName?: string | undefined;
}

interface Entry extends Hit {
  names: string[];
  comment: string;
  /** カラムのとき、テーブルの名前とコメント */
  owner: string;
}

const LIMIT = 50;

/** 大文字と小文字、全角と半角の違いをなくす */
const normalize = (text: string | undefined): string => (text ?? "").normalize("NFKC").toLowerCase();

export function buildIndex(model: Model): Entry[] {
  const entry = (hit: Hit, name: string, comment: string | undefined, owner: string): Entry => ({
    ...hit,
    names: [normalize(name), normalize(hit.logicalName)].filter((n) => n !== ""),
    comment: normalize(comment),
    owner,
  });
  const items = itemsOf(model);
  const tables = items.map((t) =>
    entry({ table: t.name, kind: viewKind(t), logicalName: t.logicalName }, t.name, t.comment, ""),
  );
  const columns = items.flatMap((t) => {
    const kind = viewKind(t);
    const owner = normalize([t.name, t.logicalName, t.comment].join("\n"));
    return t.columns.map((c) =>
      entry({ table: t.name, kind, column: c.name, logicalName: c.logicalName }, c.name, c.comment, owner),
    );
  });
  return [...tables, ...columns];
}

/** 近さ。完全一致 0、前方一致 1、部分一致 2、コメントだけの一致 3。含まなければ undefined */
function rank(e: Entry, word: string): number | undefined {
  if (e.names.includes(word)) return 0;
  if (e.names.some((n) => n.startsWith(word))) return 1;
  if (e.names.some((n) => n.includes(word))) return 2;
  return e.comment.includes(word) ? 3 : undefined;
}

/** 空白か点で区切った言葉を、すべて含むもの。空なら、最近見た順のテーブル */
export function search(index: readonly Entry[], query: string, recent: readonly string[]): Hit[] {
  const words = normalize(query)
    .split(/[\s.]+/)
    .filter((w) => w !== "");
  if (words.length === 0) {
    const tables = new Map(index.filter((e) => e.column === undefined).map((e) => [e.table, e]));
    const seen = recent.flatMap((name) => tables.get(name) ?? []);
    return [...new Set([...seen, ...tables.values()])].slice(0, LIMIT);
  }
  const found: { e: Entry; score: number }[] = [];
  for (const e of index) {
    let worst: number | undefined;
    const all = words.every((w) => {
      const r = rank(e, w);
      if (r !== undefined) worst = Math.max(worst ?? 0, r);
      return r !== undefined || e.owner.includes(w);
    });
    // テーブルの名前だけに一致したカラムは、テーブルの候補と重なるので出さない
    if (all && worst !== undefined) found.push({ e, score: worst });
  }
  const length = (e: Entry) => Math.min(...e.names.map((n) => n.length));
  return found
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(a.e.column !== undefined) - Number(b.e.column !== undefined) ||
        length(a.e) - length(b.e),
    )
    .slice(0, LIMIT)
    .map(({ e }) => e);
}
