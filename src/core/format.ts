// モデルのファイルを、画面の保存と同じ形に整える。ファイルの読み書きはしないので、別の入口からも使える。
import { readModelFile, serializeModel } from "./file.ts";
import { formatVersionOf } from "./model.ts";

export interface Formatted {
  text: string;
  /** すでに整っていて、書く必要がない */
  same: boolean;
  /** formatVersion が、DB の種類とビューの有無に合わなかったとき */
  version?: { from: number; to: number };
}

/** 内容が変わるのは、formatVersion だけ。読めないものは、ModelFileError を投げる */
export function formatModel(content: Uint8Array): Formatted {
  const { model, raw, text: before } = readModelFile(content, { fixVersion: true });
  const after = serializeModel(model);
  const from = raw.formatVersion as number;
  const to = formatVersionOf(model.database, model.views.length > 0);
  return { text: after, same: after === before, ...(from === to ? {} : { version: { from, to } }) };
}
