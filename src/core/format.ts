// モデルのファイルを、画面の保存と同じ形に整える。ファイルの読み書きはしないので、別の入口からも使える。
import { message } from "../i18n/message.ts";
import { describePath, ModelFileError, modelIn, readRaw, serializeModel } from "./file.ts";
import { type RepeatedProperty, repeatedProperties, unreadablePosition } from "./json-position.ts";
import { formatVersionOf } from "./model.ts";

export interface Formatted {
  text: string;
  /** すでに整っていて、書く必要がない */
  same: boolean;
  /** formatVersion が、DB の種類とビューの有無に合わなかったとき */
  version?: { from: number; to: number };
}

/**
 * 内容が変わるのは、formatVersion だけ。
 * 読めないもののほか、読めても、整えると黙って消える内容があれば、ModelFileError を投げる
 */
export function formatModel(content: Uint8Array): Formatted {
  const position = unreadablePosition(content);
  if (position) throw new ModelFileError(message("file.notUtf8", { ...position }), { position });
  const before = new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
  const { text, raw } = readRaw(before);
  const repeated = repeatedProperties(text);
  if (repeated.length > 0) {
    const issues = repeated.map((r) => repeatedIssue(r, raw));
    throw new ModelFileError(message("file.repeated"), { issues, raw });
  }
  const model = modelIn(raw, { fixVersion: true });
  const after = serializeModel(model);
  const from = raw.formatVersion as number;
  const to = formatVersionOf(model.database, model.views.length > 0);
  return { text: after, same: after === before, ...(from === to ? {} : { version: { from, to } }) };
}

/** 外側も重複していると、JSON Pointer と名前では、どちらの中のことか決まらないので、行と桁だけで示す */
const repeatedIssue = ({ path, position, unclear }: RepeatedProperty, raw: unknown) => ({
  path: describePath(unclear ? undefined : raw, path),
  message: message("file.duplicateProperty", { ...position }),
  code: "duplicateProperty" as const,
  position,
  ...(unclear ? {} : { place: path }),
});
