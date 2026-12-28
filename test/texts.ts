// 鍵と値の組で返るものを、利用者が読む日本語の文にして比べるための形。
import { checkDesign as check } from "../src/core/dialects/index.ts";
import type { Model } from "../src/core/model.ts";
import { type Text, translator } from "../src/i18n/message.ts";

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
