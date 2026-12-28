// check、ddl、compare、alter。結果は標準出力、知らせと失敗の理由は標準エラーに出す。
// 終了コード: 0 は違いなし、1 は確かな違い(check、ddl、alter では設計のエラー)、2 は実行できなかった、
// 3 は要確認だけ(alter では、SQL に含めていない違いが残る)。
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { includeOption, normalId } from "../core/alter/options.ts";
import { type Alteration, planAlter } from "../core/alter/plan.ts";
import { alterationJson, writeAlteration } from "../core/alter/write.ts";
import type { Renames } from "../core/compare/diff.ts";
import {
  canReview,
  compareWith,
  type Ignored,
  itemsIn,
  judge,
  type Other,
  refusal,
} from "../core/compare/evaluate.ts";
import { type Format, formatReport } from "../core/compare/report.ts";
import { hasCommands, safeJson, safeLine, safeLines, visible } from "../core/compare/safe-text.ts";
import { checkDesign, dialectOf, generateDdl } from "../core/dialects/index.ts";
import { ModelFileError, parseModel } from "../core/file.ts";
import { itemsOf, type Model } from "../core/model.ts";
import { LANGUAGE } from "../i18n/languages.ts";
import { translator } from "../i18n/message.ts";
import { hasSecret, LOCAL_DB_IGNORED, SECRET_REFUSED, wrongOption } from "../server/arguments.ts";
import { ImportError, withoutConnection } from "../server/import/connection.ts";
import { importForAlter, importModel } from "../server/import/index.ts";
import { readOther } from "../server/import/other.ts";
import { COMMAND } from "../server/program.ts";
import {
  fingerprint,
  NOTHING_REVIEWED,
  parseReviewed,
  type Reviewed,
  reviewedPathOf,
  serializeReviewed,
  withReviewed,
} from "../server/reviewed.ts";
import { ConflictError, followLinks, ModelStore } from "../server/store.ts";

export interface Output {
  stdout(text: string): void;
  stderr(text: string): void;
}

type ExitCode = 0 | 1 | 2 | 3;

const USAGE = `使い方:
  ${COMMAND} check   <モデル> [--strict] [--format text|json]
  ${COMMAND} ddl     <モデル> [--output <ファイル>]
  ${COMMAND} compare <モデル> --db [--schema <名前>]
  ${COMMAND} compare <モデル> --with <別の .kasasagi.json か、DB から書き出したファイル>
    compare に付けられる指定:
      --rename <名前>=<名前>   モデルと相手の名前の組を、改名として扱う(繰り返し可)
      --ignore description|order  論理名とコメント、カラムの順番の違いを見ない(繰り返し可)
      --reviewed <ファイル>     確認済みの記録(既定は、モデルの隣の <名前>.kasasagi-reviewed.json)
      --accept <id>             その違いを、確認済みの記録に足す(繰り返し可)
      --format text|json|markdown
  ${COMMAND} alter   <モデル> --db [--schema <名前>] [--output <ファイル>] [--no-transaction]
    alter に付けられる指定:
      --rename <名前>=<名前>   モデルと DB の名前の組を、改名の SQL にする(繰り返し可)
      --include <id>           データを失うか、失敗しうる変更を、SQL に含める(繰り返し可)
      --format text|json

終了コード: 0 違いなし、1 違いがある(check、ddl、alter では設計のエラー)、2 実行できなかった、3 要確認だけ
alter では、0 は違いのすべてを SQL にした、3 は SQL に含めていない違いが残る`;

/** 実行できなかった理由。そのまま利用者に見せる */
class CommandError extends Error {}
function fail(message: string): never {
  throw new CommandError(message);
}

/** 画面で受け取れるファイルと同じ大きさ */
const MAX_FILE = 256 * 1024 * 1024;

export async function run(args: string[], output: Output): Promise<ExitCode> {
  try {
    if (hasSecret(args)) fail(SECRET_REFUSED);
    const [command, ...rest] = args;
    if (/^(check|ddl|compare|alter)$/.test(command ?? "") && asksHelp(rest)) {
      output.stdout(`${USAGE}\n`);
      return 0;
    }
    switch (command) {
      case "check":
        return await check(rest, output);
      case "ddl":
        return await ddl(rest, output);
      case "compare":
        return await compareCommand(rest, output);
      case "alter":
        return await alter(rest, output);
      case "help":
      case "--help":
      case "-h":
        output.stdout(`${USAGE}\n`);
        return 0;
      default:
        // 打ち間違いの中に、パスワードがあるかもしれないので、値は出さない
        return fail(`check、ddl、compare、alter のどれかを指定してください\n\n${USAGE}`);
    }
  } catch (e) {
    output.stderr(`${safeLines(withoutConnection(explain(e)))}\n`);
    return 2;
  }
}

function explain(e: unknown): string {
  const { say } = translator(LANGUAGE);
  if (e instanceof ModelFileError) {
    const issues = e.issues.slice(0, 20).map((i) => `  ${visible(say(i.path))}: ${visible(say(i.message))}`);
    const more = e.issues.length > issues.length ? [`  ほか ${e.issues.length - issues.length} 件`] : [];
    return [visible(e.message), ...issues, ...more].join("\n");
  }
  if (e instanceof CommandError) return e.message;
  if (e instanceof ImportError || e instanceof ConflictError) return visible(e.message);
  const { code, name } = e as NodeJS.ErrnoException;
  return `思わぬ失敗で終わりました(${code ?? name})`;
}

/** -- の後ろは、ファイルの名前 */
function asksHelp(args: string[]): boolean {
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((a) => a === "--help" || a === "-h");
}

/** コンテナ用の指定。同じ書き方のスクリプトがそのまま動くよう、受け取って何もしない */
function ignoreLocalDb(values: { db: boolean; "local-db": boolean }, output: Output): void {
  if (!values["local-db"]) return;
  if (!values.db) fail("--local-db は --db と一緒に使ってください");
  output.stderr(`${LOCAL_DB_IGNORED}\n`);
}

function read<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  try {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true, strict: true });
    const [file] = positionals;
    if (file === undefined) return fail(`モデルのファイルを指定してください\n\n${USAGE}`);
    if (positionals.length > 1) return fail(`モデルのファイルは 1 つだけ指定してください\n\n${USAGE}`);
    return { values, file };
  } catch (e) {
    if (e instanceof CommandError) throw e;
    return fail(`${wrongOption(e)}\n\n${USAGE}`);
  }
}

function choice<T extends string>(name: string, value: string, known: readonly T[]): T {
  const found = known.find((k) => k === value);
  return found ?? fail(`${name} に使える値は ${known.join("、")} です`);
}

async function readText(path: string): Promise<string> {
  await checkFile(path);
  return readFile(path, "utf8");
}

async function checkFile(path: string): Promise<void> {
  const found = await stat(path).catch(() => undefined);
  const name = visible(basename(path));
  if (!found) fail(`ファイルを開けません: ${name}`);
  if (!found?.isFile()) fail(`ファイルではありません: ${name}`);
  if ((found?.size ?? 0) > MAX_FILE)
    fail(`ファイルが大きすぎます(${MAX_FILE / 1024 / 1024}MB まで): ${name}`);
}

async function readModel(path: string): Promise<Model> {
  if (!path.endsWith(".kasasagi.json")) {
    fail("モデルのファイルの名前は .kasasagi.json で終わるようにしてください");
  }
  return parseModel(await readText(path));
}

async function check(args: string[], output: Output): Promise<ExitCode> {
  const { values, file } = read(args, {
    strict: { type: "boolean", default: false },
    format: { type: "string", default: "text" },
  });
  const format = choice("--format", values.format, ["text", "json"]);
  const issues = checkDesign(await readModel(file), LANGUAGE);
  const [errors, warnings] = (["error", "warning"] as const).map((s) =>
    issues.filter((i) => i.severity === s),
  );
  const result = errors?.length ? "error" : warnings?.length ? "warning" : "ok";
  if (format === "json") {
    output.stdout(
      safeJson({
        outputVersion: 1,
        result,
        file: basename(file),
        issues: issues.map(({ severity, table, message }) => ({
          severity,
          ...(table ? { table } : {}),
          message,
        })),
      }),
    );
  } else {
    const lines = [
      result === "ok"
        ? `${basename(file)}: 誤りはありません`
        : `${basename(file)}: エラー ${errors?.length} 件、注意 ${warnings?.length} 件`,
      ...(errors ?? []).map((i) => `  - エラー ${i.message}`),
      ...(warnings ?? []).map((i) => `  - 注意 ${i.message}`),
    ];
    output.stdout(`${lines.map(safeLine).join("\n")}\n`);
  }
  return result === "error" || (values.strict && result === "warning") ? 1 : 0;
}

async function ddl(args: string[], output: Output): Promise<ExitCode> {
  const { values, file } = read(args, { output: { type: "string" } });
  const model = await readModel(file);
  if (hasErrors(model, "DDL", output)) return 1;
  await writeSql(generateDdl(model), values.output, output);
  if (values.output !== undefined) output.stderr(`${safeLine(`${basename(values.output)} に書きました`)}\n`);
  return 0;
}

/** 設計にエラーがあれば、理由を出して true を返す */
function hasErrors(model: Model, what: string, output: Output): boolean {
  const errors = checkDesign(model, LANGUAGE).filter((i) => i.severity === "error");
  if (errors.length === 0) return false;
  const lines = [
    `設計にエラーが ${errors.length} 件あるので、${what} を出しません`,
    ...errors.map((i) => `  - ${i.message}`),
  ];
  output.stderr(`${lines.map(safeLine).join("\n")}\n`);
  return true;
}

async function writeSql(text: string, path: string | undefined, output: Output): Promise<void> {
  if (path === undefined) {
    if (hasCommands(text)) {
      fail(
        "コメントなどに、端末や CI への命令として読まれる文字(:: で始まる行、##[、制御文字)があるので、画面には出しません。--output でファイルに書いてください",
      );
    }
    output.stdout(text);
    return;
  }
  // モデルを指すリンクにも書かない
  const target = await realpath(path).catch(() => path);
  if ([path, target].some((p) => p.endsWith(".kasasagi.json")))
    fail("--output に、モデルのファイルは指定できません");
  await writeFile(path, text).catch((e: NodeJS.ErrnoException) =>
    fail(`--output のファイルに書けません(${e.code})`),
  );
}

/** DB をモデルに合わせる SQL。安全な変更と、指定された変更だけを出し、ほかは理由を書く。DB には流さない */
async function alter(args: string[], output: Output): Promise<ExitCode> {
  const { values, file } = read(args, {
    db: { type: "boolean", default: false },
    "local-db": { type: "boolean", default: false },
    schema: { type: "string" },
    output: { type: "string" },
    "no-transaction": { type: "boolean", default: false },
    rename: { type: "string", multiple: true, default: [] },
    include: { type: "string", multiple: true, default: [] },
    format: { type: "string", default: "text" },
  });
  ignoreLocalDb(values, output);
  const format = choice("--format", values.format, ["text", "json"]);
  const mine = await readModel(file);
  if (mine.database !== "postgresql") {
    fail(
      `alter を使えるのは、PostgreSQL のモデルだけです。このモデルは ${dialectOf(mine).label} 用です。違いは compare で確かめられます`,
    );
  }
  if (!values.db) fail("alter には --db を指定してください。環境変数で指定した DB の定義を読みます");
  if (hasErrors(mine, "SQL", output)) return 1;
  const schema = values.schema ?? mine.schema ?? "public";
  const { facts, ...found } = await importForAlter({ name: mine.name, schema, connection: { tls: "" } });
  const now: Other = { ...found, theirs: { kind: "database", database: "postgresql", schema } };
  if (refusal(now) !== undefined) {
    fail(
      "DB に、見えるテーブルが 1 つもありません。接続先、スキーマ、利用者の権限を確認してください。空の DB に初めて作るときは、ddl を使ってください",
    );
  }
  const renames = readRenames(values.rename, mine, now.model);
  const include = new Set(values.include.map(normalId));
  const alteration = planAlter(mine, now, facts, { renames, include });
  refuseProblems(alteration);
  const { sql, summary } = writeAlteration(alteration, { transaction: !values["no-transaction"] });
  const needless = [...include].filter((id) => alteration.verdicts.get(id) === "safe");
  for (const id of needless)
    output.stderr(`${safeLine(`${id} は、--include で指定しなくても SQL に入ります`)}\n`);
  if (format === "json") {
    // JSON は見えない文字を番号で書くので、そのまま画面に出せる
    if (values.output !== undefined) await writeSql(sql, values.output, output);
    output.stdout(safeJson(alterationJson(alteration, sql, basename(file))));
    return alteration.omitted.length > 0 ? 3 : 0;
  }
  await writeSql(sql, values.output, output);
  const where = values.output === undefined ? " です" : ` を ${basename(values.output)} に書きました`;
  const head = `DB を、モデル ${mine.name} に合わせる SQL${where}。DB には流していません。`;
  output.stderr(`${safeLine(head)}\n\n${summary}`);
  return alteration.omitted.length > 0 ? 3 : 0;
}

/** 指定された変更を 1 つでも SQL にできなければ、一部だけの SQL を流さないように、何も出さない */
function refuseProblems({ problems }: Alteration): void {
  if (problems.length === 0) return;
  const lines = problems.flatMap(({ id, reason, needs }) => [
    `  - ${visible(id)}: ${visible(reason)}`,
    ...(needs.length > 0 ? [`      一緒に指定するもの: ${needs.map(includeOption).join(" ")}`] : []),
  ]);
  fail(["指定された変更に、SQL にできないものがあるので、SQL を出しません", ...lines].join("\n"));
}

async function compareCommand(args: string[], output: Output): Promise<ExitCode> {
  const { values, file } = read(args, {
    db: { type: "boolean", default: false },
    "local-db": { type: "boolean", default: false },
    with: { type: "string" },
    schema: { type: "string" },
    rename: { type: "string", multiple: true, default: [] },
    ignore: { type: "string", multiple: true, default: [] },
    reviewed: { type: "string" },
    accept: { type: "string", multiple: true, default: [] },
    format: { type: "string", default: "text" },
  });
  ignoreLocalDb(values, output);
  const format: Format = choice("--format", values.format, ["text", "json", "markdown"]);
  const ignore = values.ignore.map((i) => choice<Ignored>("--ignore", i, ["description", "order"]));
  if (values.db === (values.with !== undefined)) fail("--db か --with のどちらか 1 つを指定してください");
  if (values.schema !== undefined && !values.db) fail("--schema は --db と一緒に使ってください");

  const mine = await readModel(file);
  // 同じモデルなら、どのリンクから開いても同じ記録を使う
  const reviewedPath = values.reviewed ?? reviewedPathOf(await followLinks(file));
  const store = new ModelStore(reviewedPath);
  // 読めない記録を「ない」ことにすると、書き足したときに消してしまう。DB につなぐ前に確かめる
  const recorded = await readReviewed(store, values.reviewed !== undefined && values.accept.length === 0);

  const other =
    values.with === undefined ? await fromDatabase(mine, values.schema) : await fromFile(mine, values.with);
  const refused = refusal(other);
  if (refused !== undefined) fail(translator(LANGUAGE).say(refused));
  const renames = readRenames(values.rename, mine, other.model);
  const found = compareWith(mine, other, renames);
  const items = itemsIn(found);
  const accepted = values.accept.map((id) => {
    const item = items.find((i) => i.id === id);
    if (!item) return fail(`--accept の id が、今の違いの中にありません: ${visible(id)}`);
    // 見えていないものを確認済みにすると、本当に消えたときに気づけない
    if (!canReview(item))
      return fail(`権限が足りずに見えていないものは、確認済みにできません: ${visible(id)}`);
    return item;
  });
  let reviewed = recorded.value;
  if (accepted.length > 0) {
    reviewed = withReviewed(
      reviewed,
      accepted.map((i) => ({ id: i.id, fingerprint: fingerprint(i) })),
    );
    await store
      .write(serializeReviewed(reviewed), recorded.revision)
      .catch((e: NodeJS.ErrnoException) =>
        fail(e instanceof ConflictError ? e.message : `確認済みの記録を書けません(${e.code})`),
      );
    output.stderr(`${safeLine(`${basename(reviewedPath)} に ${accepted.length} 件を足しました`)}\n`);
  }

  const records = new Map(reviewed.reviewed.map((r) => [r.id, r.fingerprint]));
  const matched = items.filter((i) => records.has(i.id) && records.get(i.id) === fingerprint(i));
  const report = judge({
    mine,
    file: basename(file),
    other,
    renames,
    found,
    recorded: new Set(records.keys()),
    matched: new Set(matched.map((i) => i.id)),
    reviewedFile: basename(reviewedPath),
    ignore,
  });
  output.stdout(formatReport(report, format, LANGUAGE));
  return { same: 0, different: 1, review: 3 }[report.result] as ExitCode;
}

async function readReviewed(
  store: ModelStore,
  required: boolean,
): Promise<{ value: Reviewed; revision: string | null }> {
  const found = await store
    .read()
    .catch((e: NodeJS.ErrnoException) =>
      e instanceof ModelFileError ? fail(visible(e.message)) : fail(`確認済みの記録を開けません(${e.code})`),
    );
  if (found === null) {
    if (required) fail(`確認済みの記録がありません: ${visible(store.fileName)}`);
    return { value: NOTHING_REVIEWED, revision: null };
  }
  const value = parseReviewed(found.text) ?? fail(`確認済みの記録を読めません: ${visible(store.fileName)}`);
  return { value, revision: found.revision };
}

async function fromDatabase(mine: Model, given: string | undefined): Promise<Other> {
  const { database } = mine;
  const usesSchema = database === "postgresql";
  if (database === "sqlite" || database === "bigquery") {
    fail(`${dialectOf(mine).label} のモデルは、DB から書き出したファイルを --with で指定して比べてください`);
  }
  if (given !== undefined && !usesSchema) {
    fail("--schema は PostgreSQL だけの指定です。データベースは、環境変数 MYSQL_DATABASE で指定してください");
  }
  const schema = given ?? mine.schema ?? "public";
  // 認証局の証明書を指定しているなら、必ず確かめる。PostgreSQL は PGSSLMODE に従う
  const tls = !usesSchema && process.env.MYSQL_SSL_CA ? "verify" : "";
  const found = await importModel({ database, name: mine.name, schema, connection: { tls } });
  return { ...found, theirs: { kind: "database", database, ...(usesSchema ? { schema } : {}) } };
}

async function fromFile(mine: Model, path: string): Promise<Other> {
  await checkFile(path);
  const { database, name } = mine;
  const files = [new File([await readFile(path)], basename(path))];
  return readOther(database, name, files);
}

/** 点で区切った名前を読む。点や = を含む名前は、id と同じく "…" で囲む */
function readPath(text: string): string[] | undefined {
  const names: string[] = [];
  let rest = text;
  for (;;) {
    const part = rest.match(/^(?:"(?:[^"\\]|\\.)*"|[^".=]+)/)?.[0];
    if (part === undefined) return undefined;
    try {
      names.push(part.startsWith('"') ? JSON.parse(part) : part);
    } catch {
      return undefined;
    }
    rest = rest.slice(part.length);
    if (rest === "") return names;
    if (!rest.startsWith(".")) return undefined;
    rest = rest.slice(1);
  }
}

function readRenames(given: readonly string[], mine: Model, theirs: Model): Renames {
  const tables = new Map<string, string>();
  const columns = new Map<string, Map<string, string>>();
  const pairs = given.map((text) => {
    const at = text.match(/^(?:"(?:[^"\\]|\\.)*"|[^"=])*(?==)/)?.[0].length ?? -1;
    const [from, to] = at < 0 ? [] : [readPath(text.slice(0, at)), readPath(text.slice(at + 1))];
    if (!from || !to || from.length !== to.length || from.length > 2) {
      return fail(
        `--rename は、モデルの名前=相手の名前 の形で書いてください。カラムは 表.カラム=表.カラム です: ${visible(text)}`,
      );
    }
    return { text, from, to };
  });
  const check = (
    text: string,
    [from, to]: [string, string],
    left: string[],
    right: string[],
    map: Map<string, string>,
  ) => {
    if (!left.includes(from)) fail(`--rename の = の前の名前が、モデルにありません: ${visible(text)}`);
    if (!right.includes(to)) fail(`--rename の = の後ろの名前が、相手にありません: ${visible(text)}`);
    if (map.has(from) || [...map.values()].includes(to))
      fail(`--rename の同じ名前を 2 回使っています: ${visible(text)}`);
    map.set(from, to);
  };
  /** モデルの名前が相手にもあるなら、改名ではない */
  const leftover = (map: ReadonlyMap<string, string>, right: string[]) =>
    [...map.keys()].find((from) => right.includes(from) && ![...map.values()].includes(from));
  const namesOf = (model: Model) => itemsOf(model).map((t) => t.name);

  for (const { text, from, to } of pairs) {
    if (from.length !== 1) continue;
    check(text, [from[0] as string, to[0] as string], namesOf(mine), namesOf(theirs), tables);
  }
  const kept = leftover(tables, namesOf(theirs));
  if (kept !== undefined) fail(`${visible(kept)} は相手にもあるので、改名として扱えません`);
  for (const { text, from, to } of pairs) {
    if (from.length !== 2) continue;
    const [table, column] = from as [string, string];
    const [other, target] = to as [string, string];
    const name = tables.get(table) ?? table;
    if (other !== table && other !== name) fail(`--rename の 2 つのテーブルが違います: ${visible(text)}`);
    const [left, right] = [
      mine.tables.find((t) => t.name === table),
      theirs.tables.find((t) => t.name === name),
    ].map((t) => t?.columns.map((c) => c.name) ?? []);
    const map = columns.get(table) ?? new Map<string, string>();
    columns.set(table, map);
    check(text, [column, target], left ?? [], right ?? [], map);
    const remaining = leftover(map, right ?? []);
    if (
      remaining !== undefined &&
      !pairs.some((p) => p.from.length === 2 && p.from[0] === table && p.to[1] === remaining)
    ) {
      fail(`${visible(remaining)} は相手にもあるので、改名として扱えません`);
    }
  }
  return { tables, columns };
}
