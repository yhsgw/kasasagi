// 既存の DB の定義を、モデルにして返す。接続のためのライブラリは、使うときに読み込む。
import type { Facts } from "../../core/alter/facts.ts";
import type { Skipped } from "../../core/dialects/dialect.ts";
import type { NoteCode } from "../../core/dialects/notes.ts";
import type { Database, Model } from "../../core/model.ts";
import { message } from "../../i18n/message.ts";
import { type ConnectionInput, ImportError } from "./connection.ts";

export interface ImportRequest {
  /** DB の種類 */
  database: Database;
  /** 作るモデルの名前 */
  name: string;
  /** PostgreSQL で読むスキーマ */
  schema: string;
  connection: ConnectionInput;
}

export interface Imported {
  model: Model;
  skipped: Skipped[];
  /** 権限が足りず、見えていないものがあるかもしれない */
  partial?: true;
  /** partial でなくても、見えていないものがあるかもしれない種類。取り込めなかったものの記録にだけ使う */
  unsure?: NoteCode[];
}

/** MySQL と MariaDB の、定義の読み方 */
const sourceOf = async (database: "mysql" | "mariadb") =>
  database === "mysql"
    ? (await import("../../core/dialects/mysql/catalog.ts")).MYSQL_SOURCE
    : (await import("../../core/dialects/mariadb/catalog.ts")).MARIADB_SOURCE;

export async function importModel(request: ImportRequest): Promise<Imported> {
  const { database, name, schema, connection } = request;
  switch (database) {
    case "postgresql": {
      const [{ readCatalog }, { modelFromCatalog }] = await Promise.all([
        import("./postgresql.ts"),
        import("../../core/dialects/postgresql/catalog.ts"),
      ]);
      return modelFromCatalog(name, await readCatalog(connection, schema));
    }
    case "sqlite":
    case "bigquery":
      throw new ImportError(message("source.fileOnly"));
    case "mysql":
    case "mariadb": {
      const [{ readDefinition }, { modelFromDefinition }, source] = await Promise.all([
        import("./mysql.ts"),
        import("../../core/dialects/mysql/catalog.ts"),
        sourceOf(database),
      ]);
      return modelFromDefinition(source, name, await readDefinition(source, connection));
    }
  }
}

/** 変更用の SQL を作るために、定義と、それを使っているものを読む。PostgreSQL だけ */
export async function importForAlter(
  request: Omit<ImportRequest, "database">,
): Promise<Imported & { facts: Facts }> {
  const [{ readForAlter }, { modelFromCatalog }] = await Promise.all([
    import("./postgresql.ts"),
    import("../../core/dialects/postgresql/catalog.ts"),
  ]);
  const { catalog, facts } = await readForAlter(request.connection, request.schema);
  return { ...modelFromCatalog(request.name, catalog), facts };
}

/** 利用者が DB から書き出したファイルを読む */
export async function importFiles(database: Database, name: string, files: File[]): Promise<Imported> {
  switch (database) {
    case "sqlite": {
      const [{ readSqlite }, { modelFromSqlite }] = await Promise.all([
        import("./sqlite.ts"),
        import("../../core/dialects/sqlite/catalog.ts"),
      ]);
      return modelFromSqlite(name, await readSqlite(files));
    }
    case "mysql":
    case "mariadb": {
      const [{ modelFromDefinition, parseDefinition }, source] = await Promise.all([
        import("../../core/dialects/mysql/catalog.ts"),
        sourceOf(database),
      ]);
      const definition = parseDefinition((await files[0]?.text()) ?? "");
      if (!definition) {
        throw new ImportError(message("source.notSqlResult"));
      }
      const { refused } = source.judgeVersion(definition.version);
      if (refused) throw new ImportError(refused);
      return modelFromDefinition(source, name, definition);
    }
    case "bigquery": {
      const { modelFromDefinition, parseDefinition } = await import(
        "../../core/dialects/bigquery/catalog.ts"
      );
      const tables = parseDefinition(await Promise.all(files.map((f) => f.text())));
      if (!tables) {
        throw new ImportError(message("source.notBqJson"));
      }
      return modelFromDefinition(name, tables);
    }
    case "postgresql":
      throw new ImportError(message("source.noFiles"));
  }
}
