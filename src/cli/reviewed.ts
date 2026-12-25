// 確認済みの記録。一度見た違いを、内容の指紋と一緒に残す。内容が変わると指紋が合わなくなり、また出る。
// 接続先、利用者の名前、日時、確認した人は書かない。
import { createHash } from "node:crypto";
import * as z from "zod";
import type { Difference, Note } from "../core/compare/diff.ts";
import type { NoteCode } from "../core/dialects/notes.ts";
import { compare } from "../core/model.ts";

const Reviewed = z.strictObject({
  formatVersion: z.literal(1),
  reviewed: z.array(
    z.strictObject({
      id: z.string().min(1),
      fingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      memo: z.string().default(""),
    }),
  ),
});
export type Reviewed = z.infer<typeof Reviewed>;

export const NOTHING_REVIEWED: Reviewed = { formatVersion: 1, reviewed: [] };

/** 読めなければ undefined */
export function parseReviewed(text: string): Reviewed | undefined {
  try {
    const found = Reviewed.safeParse(JSON.parse(text)).data;
    const ids = new Set(found?.reviewed.map((r) => r.id));
    return found && ids.size === found.reviewed.length ? found : undefined;
  } catch {
    return undefined;
  }
}

/** 差分が読みやすいように、id の順に並べる */
export const serializeReviewed = (found: Reviewed): string =>
  `${JSON.stringify({ ...found, reviewed: found.reviewed.toSorted((a, b) => compare(a.id, b.id)) }, null, 2)}\n`;

/** 説明の中に、つないだデータベースの名前が入るもの。環境が違うと変わるので、指紋に入れない */
const NAMES_DATABASE: readonly NoteCode[] = ["viewDefinition", "viewDatabaseName"];
const detailOf = (n: Note | undefined) => (n && !NAMES_DATABASE.includes(n.code) ? n.detail : null);

export function fingerprint(item: Difference | Note): string {
  const content =
    "op" in item
      ? [item.op, item.mine ?? null, item.theirs ?? null, item.because?.code ?? null, detailOf(item.because)]
      : [item.code, detailOf(item)];
  return `sha256:${createHash("sha256").update(JSON.stringify(content, sortedKeys)).digest("hex")}`;
}

/** 項目の順番が違っても、同じ内容なら同じ文字列にする */
const sortedKeys = (_: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => compare(a, b)))
    : value;

/** 記録を足す。すでにあれば、メモを残して指紋だけを新しくする */
export function withReviewed(found: Reviewed, items: readonly (Difference | Note)[]): Reviewed {
  const byId = new Map(found.reviewed.map((r) => [r.id, r]));
  for (const i of items) {
    byId.set(i.id, { id: i.id, fingerprint: fingerprint(i), memo: byId.get(i.id)?.memo ?? "" });
  }
  return { ...found, reviewed: [...byId.values()] };
}
