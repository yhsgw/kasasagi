// 新しいモデルの名前。どの OS でも使え、ほかの名前と見分けられるものだけを受け付ける。
import { visible } from "../core/compare/safe-text.ts";
import { reviewedPathOf } from "./reviewed.ts";
import { temporaryNameOf } from "./store.ts";

export const SUFFIX = ".kasasagi.json";
/** 1 つの名前に使える長さ(バイト)。Linux と macOS の上限 */
const MAX_BYTES = 255;

/** 名前を使えない。理由は、名前の欄のそばに出す */
export class NameError extends Error {
  override name = "NameError";
}

/** Windows では、拡張子を付けても使えない名前 */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])\s*(\.|$)/i;

/** 打たれた名前から、ファイル名を決める。前後の空白と、打たれた拡張子は除く。使えなければ理由を投げる */
export function fileNameOf(typed: string): string {
  const trimmed = typed.normalize("NFC").trim();
  const name = trimmed.toLowerCase().endsWith(SUFFIX) ? trimmed.slice(0, -SUFFIX.length).trim() : trimmed;
  if (name === "") throw new NameError("名前を入力してください");
  if (name.startsWith(".")) throw new NameError("「.」で始まる名前は使えません");
  if (/[\\/:*?"<>|]/.test(name)) throw new NameError('名前に \\ / : * ? " < > | は使えません');
  if (visible(name) !== name) throw new NameError("名前に、改行などの見えない文字が入っています");
  if (RESERVED.test(name)) throw new NameError(`「${name}」は、Windows で使えない名前です`);
  // 保存するときに隣に置く、確認済みの記録と、その一時ファイルの名前も、上限に収める
  const longest = temporaryNameOf(reviewedPathOf(name + SUFFIX));
  const over = Buffer.byteLength(longest) - MAX_BYTES;
  if (over > 0)
    throw new NameError("名前が長すぎます。日本語なら 70 文字、英数字なら 210 文字までにしてください");
  return name + SUFFIX;
}
