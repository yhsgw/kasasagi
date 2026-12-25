// 確認済みの記録。一度見た違いを、内容の指紋と一緒に残す。内容が変わると指紋が合わなくなり、また出る。
// 接続先、利用者の名前、日時、確認した人は書かない。
import { createHash } from "node:crypto";
import * as z from "zod";
import { contentOf, type Item } from "../core/compare/evaluate.ts";
import { compare } from "../core/model.ts";

const ReviewedItem = z.strictObject({
  id: z.string().min(1),
  fingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  memo: z.string().default(""),
});
const Reviewed = z.strictObject({ formatVersion: z.literal(1), reviewed: z.array(ReviewedItem) });
export type Reviewed = z.infer<typeof Reviewed>;

/** 画面から、1 件を足すか外す。外すときは、指紋を null にする */
export const ReviewRequest = z.strictObject({
  baseRevision: z.string().nullable(),
  id: ReviewedItem.shape.id,
  fingerprint: ReviewedItem.shape.fingerprint.nullable(),
});

export const NOTHING_REVIEWED: Reviewed = { formatVersion: 1, reviewed: [] };

/** モデルの隣に置く、決まった名前 */
export const reviewedPathOf = (model: string): string => model.replace(/(\.json)?$/, "-reviewed.json");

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

/** 画面では、ブラウザの機能で同じ値を求める(src/web/compare/fingerprint.ts) */
export const fingerprint = (item: Item): string =>
  `sha256:${createHash("sha256").update(contentOf(item)).digest("hex")}`;

/** 記録を足す。すでにあれば、メモを残して指紋だけを新しくする */
export function withReviewed(
  found: Reviewed,
  items: readonly { id: string; fingerprint: string }[],
): Reviewed {
  const byId = new Map(found.reviewed.map((r) => [r.id, r]));
  for (const { id, fingerprint } of items) {
    byId.set(id, { id, fingerprint, memo: byId.get(id)?.memo ?? "" });
  }
  return { ...found, reviewed: [...byId.values()] };
}

export const withoutReviewed = (found: Reviewed, id: string): Reviewed => ({
  ...found,
  reviewed: found.reviewed.filter((r) => r.id !== id),
});
