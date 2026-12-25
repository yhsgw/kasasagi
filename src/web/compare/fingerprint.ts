import { contentOf, type Item } from "../../core/compare/evaluate.ts";

/** 確認済みの記録に入れる指紋。src/server/reviewed.ts の fingerprint と同じ値になる */
export async function fingerprint(item: Item): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(contentOf(item)));
  return `sha256:${[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
