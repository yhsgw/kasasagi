// 既存の DB の定義を、モデルにして返す。接続のためのライブラリは、使うときに読み込む。
import type { Skipped } from "../../core/dialects/dialect.ts";
import type { Model } from "../../core/model.ts";
import type { ConnectionInput } from "./connection.ts";

export interface ImportRequest {
  /** 作るモデルの名前 */
  name: string;
  schema: string;
  connection: ConnectionInput;
}

export interface Imported {
  model: Model;
  skipped: Skipped[];
}

export async function importModel({ name, schema, connection }: ImportRequest): Promise<Imported> {
  const [{ readCatalog }, { modelFromCatalog }] = await Promise.all([
    import("./postgresql.ts"),
    import("../../core/dialects/postgresql/catalog.ts"),
  ]);
  return modelFromCatalog(name, await readCatalog(connection, schema));
}
