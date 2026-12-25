// check、ddl、compare。結果は標準出力、知らせと失敗の理由は標準エラーに出す。
// 終了コード: 0 は違いなし、1 は確かな違い(check と ddl では設計のエラー)、2 は実行できなかった、3 は要確認だけ。
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { compareModels, type Renames } from "../core/compare/diff.ts";
import { renameCandidates } from "../core/compare/renames.ts";
import { checkDesign, dialectOf, generateDdl } from "../core/dialects/index.ts";
import { ModelFileError, parseModel } from "../core/file.ts";
import { FORMAT, itemsOf, type Model } from "../core/model.ts";
import { ImportError } from "../server/import/connection.ts";
import { type Imported, importFiles, importModel } from "../server/import/index.ts";
import { ConflictError, ModelStore } from "../server/store.ts";
import { type Format, formatReport, IGNORED, type Ignored, type Report } from "./report.ts";
import {
  fingerprint,
  NOTHING_REVIEWED,
  parseReviewed,
  type Reviewed,
  serializeReviewed,
  withReviewed,
} from "./reviewed.ts";
import { hasCommands, safeJson, safeLine, safeLines, visible } from "./safe-text.ts";

export interface Output {
  stdout(text: string): void;
  stderr(text: string): void;
}

type ExitCode = 0 | 1 | 2 | 3;

const USAGE = `使い方:
  kasasagi check   <モデル> [--strict] [--format text|json]
  kasasagi ddl     <モデル> [--output <ファイル>]
  kasasagi compare <モデル> --db [--schema <名前>]
  kasasagi compare <モデル> --with <別の .kasasagi.json か、DB から書き出したファイル>
    compare に付けられる指定:
      --rename 旧=新            改名として扱う。カラムは 表.旧=表.新(繰り返し可)
      --ignore description|order  論理名とコメント、カラムの順番の違いを見ない(繰り返し可)
      --reviewed <ファイル>     確認済みの記録(既定は、モデルの隣の <名前>.kasasagi-reviewed.json)
      --accept <id>             その違いを、確認済みの記録に足す(繰り返し可)
      --format text|json|markdown

終了コード: 0 違いなし、1 違いがある(check と ddl では設計のエラー)、2 実行できなかった、3 要確認だけ`;

/** 実行できなかった理由。そのまま利用者に見せる */
class CommandError extends Error {}
function fail(message: string): never {
  throw new CommandError(message);
}

/** 画面で受け取れるファイルと同じ大きさ */
const MAX_FILE = 256 * 1024 * 1024;

export async function run(args: string[], output: Output): Promise<ExitCode> {
  try {
    refuseSecrets(args);
    const [command, ...rest] = args;
    switch (command) {
      case "check":
        return await check(rest, output);
      case "ddl":
        return await ddl(rest, output);
      case "compare":
        return await compareCommand(rest, output);
      case "help":
      case "--help":
      case "-h":
        output.stdout(`${USAGE}\n`);
        return 0;
      default:
        // 打ち間違いの中に、パスワードがあるかもしれないので、値は出さない
        return fail(`check、ddl、compare のどれかを指定してください\n\n${USAGE}`);
    }
  } catch (e) {
    output.stderr(`${safeLines(withoutConnection(explain(e)))}\n`);
    return 2;
  }
}

function explain(e: unknown): string {
  if (e instanceof ModelFileError) {
    const issues = e.issues.slice(0, 20).map((i) => `  ${visible(i.path)}: ${visible(i.message)}`);
    const more = e.issues.length > issues.length ? [`  ほか ${e.issues.length - issues.length} 件`] : [];
    return [visible(e.message), ...issues, ...more].join("\n");
  }
  if (e instanceof CommandError) return e.message;
  if (e instanceof ImportError || e instanceof ConflictError) return visible(e.message);
  const { code, name } = e as NodeJS.ErrnoException;
  return `思わぬ失敗で終わりました(${code ?? name})`;
}

/** 失敗の理由から、接続先と認証情報を除く。サーバーが返す文には、利用者の名前などが入る */
function withoutConnection(message: string): string {
  const { env } = process;
  const known = [env.PGPASSWORD, env.MYSQL_PWD, env.PGHOST, env.MYSQL_HOST, env.PGUSER, env.MYSQL_USER];
  let text = message;
  for (const value of known) {
    if (!value) continue;
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, "gu"), "***");
  }
  return text
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "***")
    .replace(/\b(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{1,4}\b/gi, "***");
}

/** 端末の履歴とプロセスの一覧に残るので、パスワードは引数で受け取らない */
function refuseSecrets(args: string[]): void {
  if (args.some((a) => /^--?p(ass(word|wd)?|wd)?(=|$)/i.test(a) || /^-p./i.test(a) || a.includes("://"))) {
    fail(
      "パスワードと接続先の URL は、引数では受け取りません。環境変数(PGPASSWORD、MYSQL_PWD など)か ~/.pgpass で渡してください",
    );
  }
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
    // 知らない指定の名前だけを示す。= の後ろの値は出さない
    const name = (e as Error).message.match(/'(--?[\w-]+)/)?.[1];
    return fail(`指定が正しくありません${name ? `: ${name}` : ""}\n\n${USAGE}`);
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
  const issues = checkDesign(await readModel(file));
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
  const errors = checkDesign(model).filter((i) => i.severity === "error");
  if (errors.length > 0) {
    const lines = [
      `設計にエラーが ${errors.length} 件あるので、DDL を出しません`,
      ...errors.map((i) => `  - ${i.message}`),
    ];
    output.stderr(`${lines.map(safeLine).join("\n")}\n`);
    return 1;
  }
  const text = generateDdl(model);
  if (values.output === undefined) {
    if (hasCommands(text)) {
      fail(
        "コメントなどに、端末や CI への命令として読まれる文字(:: で始まる行、##[、制御文字)があるので、画面には出しません。--output でファイルに書いてください",
      );
    }
    output.stdout(text);
    return 0;
  }
  if (values.output.endsWith(".kasasagi.json")) fail("--output に、モデルのファイルは指定できません");
  await writeFile(values.output, text).catch((e: NodeJS.ErrnoException) =>
    fail(`--output のファイルに書けません(${e.code})`),
  );
  output.stderr(`${safeLine(`${basename(values.output)} に書きました`)}\n`);
  return 0;
}

interface Other extends Imported {
  theirs: Report["theirs"];
}

async function compareCommand(args: string[], output: Output): Promise<ExitCode> {
  const { values, file } = read(args, {
    db: { type: "boolean", default: false },
    with: { type: "string" },
    schema: { type: "string" },
    rename: { type: "string", multiple: true, default: [] },
    ignore: { type: "string", multiple: true, default: [] },
    reviewed: { type: "string" },
    accept: { type: "string", multiple: true, default: [] },
    format: { type: "string", default: "text" },
  });
  const format: Format = choice("--format", values.format, ["text", "json", "markdown"]);
  const ignore = values.ignore.map((i) => choice("--ignore", i, Object.keys(IGNORED) as Ignored[]));
  if (values.db === (values.with !== undefined)) fail("--db か --with のどちらか 1 つを指定してください");
  if (values.schema !== undefined && !values.db) fail("--schema は --db と一緒に使ってください");

  const mine = await readModel(file);
  const reviewedPath = values.reviewed ?? file.replace(/\.json$/, "-reviewed.json");
  const store = new ModelStore(reviewedPath);
  // 読めない記録を「ない」ことにすると、書き足したときに消してしまう。DB につなぐ前に確かめる
  const recorded = await readReviewed(store, values.reviewed !== undefined && values.accept.length === 0);

  const other =
    values.with === undefined ? await fromDatabase(mine, values.schema) : await fromFile(mine, values.with);
  const from = other.theirs.kind === "model" ? "model" : "database";
  if (from === "database" && itemsOf(other.model).length === 0) {
    fail(
      "相手に、見えるテーブルが 1 つもありません。接続先やファイルの指定と、DB の利用者の権限を確認してください(MySQL と MariaDB では、有効でないロールの権限は使えません)",
    );
  }
  const renames = readRenames(values.rename, mine, other.model);
  const found = compareModels(mine, other.model, {
    from,
    skipped: other.skipped,
    partial: other.partial ?? false,
    renames,
  });

  const notes = found.notes.filter((n) => n.review);
  const items = [...found.differences, ...notes];
  const accepted = values.accept.map((id) => {
    const item = items.find((i) => i.id === id);
    if (!item) return fail(`--accept の id が、今の違いの中にありません: ${visible(id)}`);
    // 見えていないものを確認済みにすると、本当に消えたときに気づけない
    if ("hidden" in item)
      return fail(`権限が足りずに見えていないものは、確認済みにできません: ${visible(id)}`);
    return item;
  });
  let reviewed = recorded.value;
  if (accepted.length > 0) {
    reviewed = withReviewed(reviewed, accepted);
    await store
      .write(serializeReviewed(reviewed), recorded.revision)
      .catch((e: NodeJS.ErrnoException) =>
        fail(e instanceof ConflictError ? e.message : `確認済みの記録を書けません(${e.code})`),
      );
    output.stderr(`${safeLine(`${basename(reviewedPath)} に ${accepted.length} 件を足しました`)}\n`);
  }

  const records = new Map(reviewed.reviewed.map((r) => [r.id, r.fingerprint]));
  const isReviewed = (i: (typeof items)[number]) => !("hidden" in i) && records.get(i.id) === fingerprint(i);
  const ignored: Report["ignored"] = {};
  const open = found.differences.filter((d) => {
    if (isReviewed(d)) return false;
    const group = ignore.find((i) => i === d.group);
    if (group) ignored[group] = (ignored[group] ?? 0) + 1;
    return !group;
  });
  const openNotes = notes.filter((n) => !isReviewed(n));
  const sure = open.some((d) => d.certainty === "sure");
  const result = sure ? "different" : open.length + openNotes.length > 0 || other.partial ? "review" : "same";
  const ids = new Set(items.map((i) => i.id));
  const report: Report = {
    result,
    mine: { file: basename(file) },
    theirs: { ...other.theirs, ...(other.partial ? { partial: true } : {}) },
    differences: open,
    // 確認済みにしたものは、もう改名の候補にしない
    renameCandidates: renameCandidates(mine, other.model, { ...found, differences: open }, renames),
    notCompared: openNotes,
    information: found.notes.filter((n) => !n.review),
    reviewed: items.filter(isReviewed).length,
    changed: new Set(items.filter((i) => records.has(i.id) && !isReviewed(i)).map((i) => i.id)),
    unusedReviews: [...records.keys()].filter((id) => !ids.has(id)),
    ignored,
    moved: found.moved,
    reviewedFile: basename(reviewedPath),
  };
  output.stdout(formatReport(report, format));
  return result === "different" ? 1 : result === "review" ? 3 : 0;
}

async function readReviewed(
  store: ModelStore,
  required: boolean,
): Promise<{ value: Reviewed; revision: string | null }> {
  const found = await store
    .read()
    .catch((e: NodeJS.ErrnoException) => fail(`確認済みの記録を開けません(${e.code})`));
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
  const { database } = mine;
  const file = basename(path);
  const content = await readFile(path);
  if (isModel(content)) {
    const model = parseModel(content.toString("utf8"));
    if (model.database !== database) {
      fail(
        `DB の種類が違うモデルは比べられません(${dialectOf(mine).label} と ${dialectOf(model).label})。画面の「別の DB の下書き」で、同じ種類にしてから比べてください`,
      );
    }
    return { model, skipped: [], theirs: { kind: "model", database, file } };
  }
  if (database === "postgresql") {
    fail("PostgreSQL のモデルと比べられるファイルは .kasasagi.json だけです。DB とは --db で比べてください");
  }
  const found = await importFiles(database, mine.name, [new File([content], file)]);
  return { ...found, theirs: { kind: "file", database, file } };
}

/** 名前ではなく、中身で見分ける */
function isModel(content: Buffer): boolean {
  if (!/^(\uFEFF)?\s*\{/.test(content.subarray(0, 1024).toString("utf8"))) return false;
  try {
    return JSON.parse(content.toString("utf8").replace(/^\uFEFF/, "")).format === FORMAT;
  } catch {
    return false;
  }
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
      return fail(`--rename は、旧=新 か 表.旧=表.新 の形で書いてください: ${visible(text)}`);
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
    if (!left.includes(from)) fail(`--rename の古い名前が、モデルにありません: ${visible(text)}`);
    if (!right.includes(to)) fail(`--rename の新しい名前が、相手にありません: ${visible(text)}`);
    if (map.has(from) || [...map.values()].includes(to))
      fail(`--rename の同じ名前を 2 回使っています: ${visible(text)}`);
    map.set(from, to);
  };
  /** 古い名前が相手にも残っているなら、改名ではなく追加 */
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
