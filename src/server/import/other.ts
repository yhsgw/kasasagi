// 比べる相手のファイルを読む。別のモデルか、DB から書き出した定義かは、名前ではなく中身で見分ける。
import type { Other } from "../../core/compare/evaluate.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import { readModelFile } from "../../core/file.ts";
import { type Database, FORMAT } from "../../core/model.ts";
import { message } from "../../i18n/message.ts";
import { ImportError } from "./connection.ts";
import { importFiles } from "./index.ts";

/** name は、書き出した定義から作るモデルの名前 */
export async function readOther(database: Database, name: string, files: File[]): Promise<Other> {
  const [first, ...rest] = files;
  if (first === undefined) throw new ImportError(message("source.chooseFile"));
  const file = first.name;
  const content = await modelContent(first);
  if (content !== undefined) {
    if (rest.length > 0) throw new ImportError(message("source.oneModel"));
    const { model } = readModelFile(content);
    if (model.database !== database) {
      const [mine, theirs] = [dialectOf({ database }).label, dialectOf(model).label];
      throw new ImportError(message("source.otherDatabase", { mine, theirs }));
    }
    return { model, skipped: [], theirs: { kind: "model", database, file } };
  }
  if (database === "postgresql") {
    throw new ImportError(message("source.modelOnly"));
  }
  const found = await importFiles(database, name, files);
  const more = rest.length > 0 ? { moreFiles: rest.length } : {};
  return { ...found, theirs: { kind: "file", database, file, ...more } };
}

/** モデルのファイルなら、文字にする前の中身を返す。text() は、BOM を落とす */
async function modelContent(file: File): Promise<Uint8Array | undefined> {
  if (!/^\s*\{/.test(await file.slice(0, 1024).text())) return undefined;
  const content = await file.bytes();
  try {
    return JSON.parse(new TextDecoder().decode(content)).format === FORMAT ? content : undefined;
  } catch {
    return undefined;
  }
}
