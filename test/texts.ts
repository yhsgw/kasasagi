// 鍵と値の組で返るものを、利用者が読む日本語の文にして比べるための形。
import { expect } from "vitest";
import type { Alteration } from "../src/core/alter/plan.ts";
import { stepsOf } from "../src/core/alter/steps.ts";
import {
  alterationJson as toJson,
  type Written,
  writeAlteration as writeAlter,
} from "../src/core/alter/write.ts";
import { convertModel as convert } from "../src/core/convert/index.ts";
import { checkDesign as check } from "../src/core/dialects/index.ts";
import type { Database, Model } from "../src/core/model.ts";
import { type Text, translator } from "../src/i18n/message.ts";
import { receivedText } from "../src/i18n/received.ts";
import { withoutComments } from "./sql-comments.ts";

const { say: write, list } = translator("ja");
/** 何もなければ undefined のまま返す */
export function say(text: Text): string;
export function say(text: Text | undefined): string | undefined;
export function say(text: Text | undefined): string | undefined {
  return text === undefined ? undefined : write(text);
}
export const sayAll = (texts: readonly Text[] | undefined): string | undefined =>
  texts && list(texts.map(write));
export const checkDesign = (model: Model) => check(model, "ja");
export const convertModel = (source: Model, to: Database) => {
  const { model, notes } = convert(source, to);
  return { model, notes: notes.map((n) => ({ ...n, target: write(n.target), message: write(n.message) })) };
};
/** サーバーの応答の、断った理由 */
export const received = <T extends object>(body: T) =>
  "error" in body ? { ...body, error: write(receivedText(body.error)) } : body;

/** 変更用の SQL。案内する文書は、版で変わらない場所にしておく */
export const GUIDE = "docs/safe-changes.md";
/** どの入力でも、コメントを除いた SQL が手順の文だけで、日英で同じことを確かめてから、日本語のものを返す */
export function writeAlteration(a: Alteration, { transaction }: { transaction: boolean }) {
  const steps = stepsOf(a, transaction).flatMap((s) => s.sql);
  const wanted = transaction && steps.length > 0 ? ["BEGIN;", ...steps, "COMMIT;"] : steps;
  const [ja, en] = (["ja", "en"] as const).map((language) => {
    const written = writeAlter(a, { transaction, guide: GUIDE, language });
    expect(withoutComments(written.sql), language).toBe(withoutComments(wanted.join("\n")));
    return written;
  }) as [Written, Written];
  // コメントの行の数、つまり確認と注意の数も同じ
  expect(en.sql.split("\n").length).toBe(ja.sql.split("\n").length);
  expect(en.summary.split("\n").length).toBe(ja.summary.split("\n").length);
  return ja;
}
/** 利用者が読む文。ほかは、どの言語でも同じにする */
const SENTENCES = new Set(["action", "reason", "text", "notes", "kind", "name", "detail"]);
export function alterationJson(a: Alteration, sql: string, file: string) {
  const [ja, en] = (["ja", "en"] as const).map((language) => toJson(a, sql, file, language));
  const codes = (value: unknown) =>
    JSON.stringify(value, (key, v) => (SENTENCES.has(key) ? (Array.isArray(v) ? v.length : "") : v));
  expect(codes(en)).toBe(codes(ja));
  return ja;
}
/** 理由を、日本語の文にして読む */
export const omittedOf = (a: Alteration) => a.omitted.map((o) => ({ ...o, reason: write(o.reason) }));
export const problemsOf = (a: Alteration) => a.problems.map((p) => ({ ...p, reason: write(p.reason) }));
