// 比べる相手のファイルを読む。別のモデルか、DB から書き出した定義かは、名前ではなく中身で見分ける。
import type { Other } from "../../core/compare/evaluate.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import { parseModel } from "../../core/file.ts";
import { type Database, FORMAT } from "../../core/model.ts";
import { message } from "../../i18n/message.ts";
import { ImportError } from "./connection.ts";
import { importFiles } from "./index.ts";

/** name は、書き出した定義から作るモデルの名前 */
export async function readOther(database: Database, name: string, files: File[]): Promise<Other> {
  const [first, ...rest] = files;
  if (first === undefined) throw new ImportError(message("source.chooseFile"));
  const file = first.name;
  const text = await modelText(first);
  if (text !== undefined) {
    if (rest.length > 0) throw new ImportError(message("source.oneModel"));
    const model = parseModel(text);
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

/** モデルのファイルなら、その文字を返す */
async function modelText(file: File): Promise<string | undefined> {
  if (!/^(\uFEFF)?\s*\{/.test(await decode(file.slice(0, 1024)))) return undefined;
  const text = await decode(file);
  try {
    return JSON.parse(text.replace(/^\uFEFF/, "")).format === FORMAT ? text : undefined;
  } catch {
    return undefined;
  }
}

/** text() は BOM を落とす。残しておき、読む側に任せる */
const decode = async (blob: Blob): Promise<string> =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(await blob.arrayBuffer());
