// SQLite の定義を読んで、JSON で標準出力に書く。sqlite.ts が、権限を絞った別のプロセスとして動かす。
// 引数は、種類(db か sql)とファイルの場所。
import { readFileSync } from "node:fs";
import { constants, DatabaseSync } from "node:sqlite";
import type {
  SqliteColumn,
  SqliteDefinition,
  SqliteForeignKey,
  SqliteIndex,
  SqliteTable,
} from "../../core/dialects/sqlite/catalog.ts";
import { splitStatements, tokenize } from "../../core/dialects/sqlite/parse.ts";

/** 読めなかった理由。文は sqlite.ts で作る。このプロセスは、訳のファイルを読めない */
export interface ReadFailure {
  code: "noTables" | "badSql" | "corrupt" | "other";
  /** SQLite が返した文 */
  reason?: string;
}
class ReadError extends Error {
  readonly failure: ReadFailure;
  constructor(failure: ReadFailure) {
    super(failure.code);
    this.failure = failure;
  }
}

const LIMITS = {
  length: 64 * 1024 * 1024,
  sqlLength: 1_000_000,
  column: 2000,
  exprDepth: 200,
  compoundSelect: 50,
  triggerDepth: 1,
  attach: 0,
};

/** 定義を作る文だけを実行する。データを入れる文や、設定を変える文は飛ばす */
const RUNS = new Set(["create", "alter", "drop"]);
/** 全文検索などの仮想テーブルが、内部で使うテーブルの名前の終わり */
const SHADOW = /_(?:data|idx|content|docsize|config|segments|segdir|stat|node|rowid|parent)$/i;

const { SQLITE_OK, SQLITE_DENY } = constants;
const DENIED = new Set([
  constants.SQLITE_ATTACH,
  constants.SQLITE_DETACH,
  constants.SQLITE_CREATE_VTABLE,
  constants.SQLITE_DROP_VTABLE,
  constants.SQLITE_RECURSIVE,
]);

function runSql(db: DatabaseSync, sql: string): SqliteDefinition["notes"] {
  const notes: SqliteDefinition["notes"] = [];
  const virtual: string[] = [];
  let made = 0;
  let firstError: string | undefined;
  // CREATE TABLE … AS SELECT は、短い文でも際限なくデータを作れる。SQLite の確保するメモリには
  // --max-old-space-size が効かないので、CREATE の文では問い合わせを断る。ALTER TABLE は、SQLite が内部で問い合わせる
  let creating = false;
  db.setAuthorizer((action, _a, name) =>
    DENIED.has(action) ||
    (creating && action === constants.SQLITE_SELECT) ||
    (action === constants.SQLITE_FUNCTION && name === "load_extension")
      ? SQLITE_DENY
      : SQLITE_OK,
  );
  for (const { text, words } of splitStatements(sql)) {
    if (!RUNS.has(words[0] ?? "")) continue;
    const code = tokenize(text).filter((t) => t.kind !== "comment");
    const name = objectName(code);
    if (code[1]?.value === "virtual") {
      virtual.push(name.toLowerCase());
      notes.push({ code: "virtualTable", name, detail: "" });
      continue;
    }
    const owner = virtual.find((v) => name.toLowerCase().startsWith(`${v}_`));
    if (/^sqlite_/i.test(name) || (owner !== undefined && SHADOW.test(name))) continue;
    creating = code[0]?.value === "create";
    try {
      db.exec(text);
      made++;
    } catch (e) {
      firstError ??= (e as Error).message;
      const { message } = e as Error;
      const refused = message.startsWith("not authorized");
      notes.push({
        code: "statement",
        name,
        detail: refused ? { code: "notDefinition" } : message,
      });
    }
  }
  db.setAuthorizer(null);
  if (made === 0) {
    throw new ReadError(
      firstError === undefined ? { code: "noTables" } : { code: "badSql", reason: firstError },
    );
  }
  return notes;
}

/** CREATE、ALTER、DROP の対象の名前 */
function objectName(code: ReturnType<typeof tokenize>): string {
  const skipped =
    /^(create|alter|drop|temp|temporary|unique|virtual|table|index|view|trigger|if|not|exists)$/;
  return (
    code.find((t) => t.kind !== "word" || !skipped.test(t.value))?.text.replace(/^["'`[]|["'`\]]$/g, "") ?? ""
  );
}

function readDefinition(db: DatabaseSync, notes: SqliteDefinition["notes"]): SqliteDefinition {
  const all = <T>(sql: string, ...values: string[]): T[] => db.prepare(sql).all(...values) as T[];
  const COLUMNS =
    'SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid';
  /** 元のテーブルがないビューなどは、カラムを読むときに失敗する。ほかの定義は読み続ける */
  const viewColumns = (name: string): Pick<SqliteTable, "columns" | "indexes" | "foreignKeys"> => {
    let columns: SqliteColumn[] = [];
    try {
      columns = all<SqliteColumn>(COLUMNS, name);
    } catch (e) {
      notes.push({ code: "viewError", name, detail: (e as Error).message });
    }
    return { columns, indexes: [], foreignKeys: [] };
  };
  for (const { name } of all<{ name: string }>("SELECT name FROM sqlite_temp_schema WHERE type = 'view'")) {
    notes.push({ code: "temporaryView", name, detail: "" });
  }
  const schema = new Map(
    all<{ name: string; sql: string | null }>(
      "SELECT name, sql FROM sqlite_schema WHERE type IN ('table', 'view')",
    ).map((r) => [r.name, r.sql]),
  );
  const tables = all<Pick<SqliteTable, "name" | "type" | "wr" | "strict">>(
    "SELECT name, type, wr, strict FROM pragma_table_list WHERE schema = 'main'",
  ).map((t): SqliteTable => {
    if (t.type === "view") return { ...t, sql: schema.get(t.name) ?? null, ...viewColumns(t.name) };
    const plain = t.type === "table" && !/^(sqlite_|_cf_)/i.test(t.name);
    return {
      ...t,
      sql: schema.get(t.name) ?? null,
      columns: plain ? all<SqliteColumn>(COLUMNS, t.name) : [],
      indexes: plain
        ? all<Omit<SqliteIndex, "columns">>(
            'SELECT name, "unique", origin, partial FROM pragma_index_list(?)',
            t.name,
          ).map((i) => ({
            ...i,
            columns: all<SqliteIndex["columns"][number]>(
              'SELECT name, "desc", coll FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno',
              i.name,
            ),
          }))
        : [],
      foreignKeys: plain
        ? all<SqliteForeignKey>(
            'SELECT id, seq, "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?)',
            t.name,
          )
        : [],
    };
  });
  const triggers = all<{ name: string; table: string }>(
    "SELECT name, tbl_name AS \"table\" FROM sqlite_schema WHERE type = 'trigger'",
  );
  return { tables, triggers, notes };
}

function main([kind, path]: string[]): SqliteDefinition {
  if (path === undefined) throw new Error("no file");
  if (kind === "db") {
    const db = new DatabaseSync(path, { readOnly: true, limits: LIMITS });
    // DB の中の定義が、読むだけのつもりで関数などを動かさないようにする
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON");
    return readDefinition(db, []);
  }
  const db = new DatabaseSync(":memory:", { limits: LIMITS });
  // 上の決まりをすり抜けるものがあっても、データの大きさを 64MB ほど(4KB のページで)に抑える
  db.exec("PRAGMA max_page_count = 16384; PRAGMA temp.max_page_count = 16384");
  const text = new TextDecoder().decode(readFileSync(path));
  return readDefinition(db, runSql(db, text));
}

let result: SqliteDefinition | { error: ReadFailure };
try {
  result = main(process.argv.slice(2));
} catch (e) {
  const { message, errcode } = e as Error & { errcode?: number };
  const corrupt = errcode === 11 || errcode === 26;
  if (e instanceof ReadError) result = { error: e.failure };
  else result = { error: corrupt ? { code: "corrupt" } : { code: "other", reason: message } };
}
process.stdout.write(JSON.stringify(result));
