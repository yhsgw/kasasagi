// 新しいモデルの名前。どの OS でも使え、ほかの名前と見分けられるものだけを受け付ける。
import { visible } from "../core/compare/safe-text.ts";
import { notImportedPathOf } from "../core/not-imported.ts";
import { message, TextError } from "../i18n/message.ts";
import { temporaryNameOf } from "./store.ts";

export const SUFFIX = ".kasasagi.json";
/** 1 つの名前に使える長さ(バイト)。Linux と macOS の上限 */
const MAX_BYTES = 255;

/** 名前を使えない。理由は、名前の欄のそばに出す */
export class NameError extends TextError {
  override name = "NameError";
}

/** Windows では、拡張子を付けても使えない名前 */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])\s*(\.|$)/i;

/** 打たれた名前から、ファイル名を決める。前後の空白と、打たれた拡張子は除く。使えなければ理由を投げる */
export function fileNameOf(typed: string): string {
  const trimmed = typed.normalize("NFC").trim();
  const name = trimmed.toLowerCase().endsWith(SUFFIX) ? trimmed.slice(0, -SUFFIX.length).trim() : trimmed;
  if (name === "") throw new NameError(message("newName.empty"));
  if (name.startsWith(".")) throw new NameError(message("newName.dot"));
  if (/[\\/:*?"<>|]/.test(name)) throw new NameError(message("newName.symbols"));
  if (visible(name) !== name) throw new NameError(message("newName.invisible"));
  if (RESERVED.test(name)) throw new NameError(message("newName.reserved", { name }));
  // 保存するときに隣に置く記録と、その一時ファイルの名前も、上限に収める。いちばん長いもので決める
  const longest = temporaryNameOf(notImportedPathOf(name + SUFFIX));
  const over = Buffer.byteLength(longest) - MAX_BYTES;
  if (over > 0) throw new NameError(message("newName.long"));
  return name + SUFFIX;
}
