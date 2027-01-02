// check、ddl、compare、alter、format、show、import、guide。結果は標準出力、知らせと失敗の理由は標準エラーに出す。
// 終了コード: 0 は違いなし、1 は確かな違い(check、ddl、alter では設計のエラー、format --check では整っていない)、2 は実行できなかった、
// 3 は要確認だけ(alter では、SQL に含めていない違いが残る。import では、作ったが、図にできないものがある)。
import { readFileSync, rmSync } from "node:fs";
import { access, constants, lstat, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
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
import { hasCommands, safeJson, safeLine } from "../core/compare/safe-text.ts";
import { checkDesign, dialectOf, findIssues, generateDdl } from "../core/dialects/index.ts";
import { ModelFileError, parseModel, type ReadModel, readModelFile, serializeModel } from "../core/file.ts";
import { formatModel } from "../core/format.ts";
import { missingLines, reportImport, writeImport } from "../core/import-report.ts";
import { reasonOf, reportDesign, reportInvalid } from "../core/issue-report.ts";
import { DATABASES, type Database, emptyModel, itemsOf, type Model } from "../core/model.ts";
import {
  describeUnread,
  isUnread,
  itemsFrom,
  type NotImported,
  notImportedPathOf,
  noticeLines,
  serializeNotImported,
  splitUnchecked,
  summarize,
  withNotice,
} from "../core/not-imported.ts";
import { excerptOf, findNames, listModel, writeExcerpt, writeListing } from "../core/show.ts";
import { LANGUAGES, type Language } from "../i18n/languages.ts";
import { type Message, message, type Text, type Translator, translator } from "../i18n/message.ts";
import {
  hasSecret,
  LOCAL_DB_IGNORED,
  SECRET_REFUSED,
  takeLanguage,
  WRONG_LANGUAGE,
  wrongOption,
} from "../server/arguments.ts";
import { onExit } from "../server/cleanup.ts";
import { hideConnection, ImportError } from "../server/import/connection.ts";
import { importFiles, importForAlter, importModel } from "../server/import/index.ts";
import { readOther } from "../server/import/other.ts";
import { SUFFIX } from "../server/new-name.ts";
import { readRecord } from "../server/not-imported.ts";
import { COMMAND, documentUrl, guideFile } from "../server/program.ts";
import {
  fingerprint,
  NOTHING_REVIEWED,
  parseReviewed,
  type Reviewed,
  reviewedPathOf,
  serializeReviewed,
  withReviewed,
} from "../server/reviewed.ts";
import { ConflictError, codeOf, fileProblem, followLinks, ModelStore } from "../server/store.ts";

export interface Output {
  stdout(text: string): void;
  stderr(text: string): void;
}

type ExitCode = 0 | 1 | 2 | 3;

/** 出力先と、その言語 */
interface Terminal extends Output {
  t: Translator;
}
/** 1 行ずつ出す。値の中の改行や命令は、見える形に直す */
const print = (to: (text: string) => void, lines: readonly string[]): void =>
  to(`${lines.map(safeLine).join("\n")}\n`);

/** 出す文と、その前に置く字下げ */
type Line = Text | { indent: string; text: Text };
/** 実行できなかった理由。そのまま利用者に見せる */
class CommandError extends Error {
  readonly lines: readonly Line[];
  constructor(lines: readonly Line[]) {
    super();
    this.lines = lines;
  }
}
/** 指定の誤り。使い方も出す */
class UsageError extends CommandError {}
function fail(...lines: Line[]): never {
  throw new CommandError(lines);
}
function misused(reason: Text): never {
  throw new UsageError([reason]);
}

/** 画面で受け取れるファイルと同じ大きさ */
const MAX_FILE = 256 * 1024 * 1024;

/** 名前は、packaging/bin/kasasagi.js と ./kasasagi にも書く。漏れると、画面の起動として扱われる */
const COMMANDS: Readonly<Record<string, (args: string[], terminal: Terminal) => Promise<ExitCode>>> = {
  check,
  ddl,
  compare: compareCommand,
  alter,
  format: formatCommand,
  show,
  import: importCommand,
  guide,
};
export const COMMAND_NAMES: readonly string[] = Object.keys(COMMANDS);

/** given は、--lang がないときの言語。省くと、環境変数で決める */
export async function run(args: string[], output: Output, given?: Language): Promise<ExitCode> {
  const chosen = takeLanguage(args, given);
  const t = translator(chosen.language);
  const terminal: Terminal = { ...output, t };
  const usage = t("cli.usage", { command: COMMAND, languages: LANGUAGES, databases: DATABASES });
  try {
    if (hasSecret(args)) fail(SECRET_REFUSED);
    if (chosen.wrong) fail(WRONG_LANGUAGE);
    const [command, ...rest] = chosen.rest;
    const known = COMMAND_NAMES.includes(command ?? "") ? COMMANDS[command as string] : undefined;
    if (known ? asksHelp(rest) : ["help", "--help", "-h"].includes(command ?? "")) {
      output.stdout(`${usage}\n`);
      return 0;
    }
    // 打ち間違いの中に、パスワードがあるかもしれないので、値は出さない
    return known ? await known(rest, terminal) : misused(message("cli.unknownCommand"));
  } catch (e) {
    // 接続先と認証情報は、文にする前の値から除く。決まった文は変えない
    const say = (text: Text) => t.say(hideConnection(text));
    const lines = explain(e).map((l) =>
      typeof l === "object" && "indent" in l ? `${l.indent}${say(l.text)}` : say(l),
    );
    print(output.stderr, e instanceof UsageError ? [...lines, "", ...usage.split("\n")] : lines);
    return 2;
  }
}

const unexpectedIn = (code: string): Message => message("cli.unexpected", { code });
/** run の外で失敗したときの文 */
export const unexpectedFailure = (name: string): string =>
  translator(takeLanguage(process.argv.slice(2)).language).say(unexpectedIn(name));

function explain(e: unknown): readonly Line[] {
  if (e instanceof ModelFileError) {
    const issues = e.issues.slice(0, 20).map((i) => ({
      indent: "  ",
      text: message("common.at", { place: i.path, text: i.message }),
    }));
    const more = e.issues.length - issues.length;
    return [
      reasonOf(e),
      ...issues,
      ...(more > 0 ? [{ indent: "  ", text: message("common.more", { count: more }) }] : []),
    ];
  }
  if (e instanceof CommandError) return e.lines;
  if (e instanceof ImportError || e instanceof ConflictError) return [e.text];
  const { code, name } = e as NodeJS.ErrnoException;
  return [unexpectedIn(code ?? name)];
}

/** -- の後ろは、ファイルの名前 */
function asksHelp(args: string[]): boolean {
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((a) => a === "--help" || a === "-h");
}

/** コンテナ用の指定。同じ書き方のスクリプトがそのまま動くよう、受け取って何もしない */
function ignoreLocalDb(values: { db: boolean; "local-db": boolean }, { stderr, t }: Terminal): void {
  if (!values["local-db"]) return;
  if (!values.db) fail(message("cli.localDbAlone"));
  print(stderr, [t.say(LOCAL_DB_IGNORED)]);
}

function argumentsOf<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (e) {
    return misused(wrongOption(e));
  }
}
function read<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  const { values, positionals } = argumentsOf(args, options);
  const [file] = positionals;
  if (file === undefined) return misused(message("cli.noFile"));
  if (positionals.length > 1) return misused(message("cli.manyFiles"));
  return { values, file };
}

function choice<T extends string>(name: string, value: string, known: readonly T[]): T {
  const found = known.find((k) => k === value);
  return found ?? fail(message("cli.choices", { option: name, values: known }));
}

async function checkFile(path: string): Promise<void> {
  const found = await stat(path).catch(() => undefined);
  const file = basename(path);
  if (!found) fail(message("cli.cannotOpen", { file }));
  if (!found?.isFile()) fail(message("server.notFile", { file }));
  if ((found?.size ?? 0) > MAX_FILE) fail(message("cli.tooLarge", { limit: MAX_FILE / 1024 / 1024, file }));
}

const isModelName = (path: string): boolean => path.endsWith(SUFFIX);
async function readModel(path: string): Promise<ReadModel> {
  if (!isModelName(path)) {
    fail(message("cli.modelName"));
  }
  await checkFile(path);
  return readModelFile(await readFile(path));
}

/** 読めないモデルだったときの、JSON での知らせ方。JSON を選んでいなければ、何もしない */
type Invalid = (error: ModelFileError, path: string) => void;
const invalidIn =
  (format: string, { stdout, t }: Terminal): Invalid =>
  (error, path) => {
    if (format === "json") stdout(safeJson(reportInvalid(error, basename(path), t.language)));
  };

/** モデルとして読めなければ、JSON で知らせてから、ほかの失敗と同じように止まる */
async function readOrReport(path: string, invalid: Invalid): Promise<ReadModel> {
  try {
    return await readModel(path);
  } catch (e) {
    if (e instanceof ModelFileError) invalid(e, path);
    throw e;
  }
}

/** 隣に置いた、取り込めなかった定義の記録。読めなければ、その理由 */
async function readNotImported(
  path: string,
): Promise<{ file: string; found: NotImported | undefined } | { unread: Message }> {
  // 同じモデルなら、どのリンクから開いても同じ記録を使う
  const store = new ModelStore(notImportedPathOf(await followLinks(path)));
  const file = store.fileName;
  try {
    const { found } = await readRecord(store);
    return found && isUnread(found) ? { unread: describeUnread(file, found) } : { file, found };
  } catch (e) {
    const code = codeOf(e);
    if (!(e instanceof ModelFileError) && code === undefined) throw e;
    const reason = e instanceof ModelFileError ? e.text : (fileProblem(e) ?? unexpectedIn(code as string));
    return { unread: message("cli.missingUnread", { file, reason }) };
  }
}
function countsOf(found: NotImported, model: Model, file: string) {
  const { open, elsewhere, handled } = summarize(found, model);
  const { missing, unchecked } = splitUnchecked([...open, ...elsewhere]);
  return {
    ...{ file, open: missing.length, handled: handled.length },
    ...(unchecked.length > 0 ? { unchecked: unchecked.length } : {}),
  };
}

async function check(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { stdout, stderr, t } = terminal;
  const { values, file } = read(args, {
    strict: { type: "boolean", default: false },
    format: { type: "string", default: "text" },
  });
  const format = choice("--format", values.format, ["text", "json"]);
  const { model, raw } = await readOrReport(file, invalidIn(format, terminal));
  const issues = reportDesign(model, raw, findIssues(model), t.language);
  const of = (severity: "error" | "warning") =>
    issues.filter((i) => i.severity === severity).map((i) => i.message);
  const [errors, warnings] = [of("error"), of("warning")];
  const result = errors.length > 0 ? "error" : warnings.length > 0 ? "warning" : "ok";
  // 取り込めなかった定義は、設計の誤りではないので、注意には数えず、結果も変えない
  const record = await readNotImported(file);
  const missing = "found" in record && record.found ? countsOf(record.found, model, record.file) : undefined;
  if ("unread" in record) print(stderr, [t.say(record.unread)]);
  if (format === "json") {
    const notImported = missing && { notImported: missing };
    stdout(safeJson({ outputVersion: 1, result, file: basename(file), issues, ...notImported }));
  } else {
    const name = basename(file);
    print(stdout, [
      result === "ok"
        ? t("cli.noIssues", { file: name })
        : t("cli.issues", { file: name, errors: errors.length, warnings: warnings.length }),
      ...errors.map((text) => `  - ${t("cli.error", { text })}`),
      ...warnings.map((text) => `  - ${t("cli.warning", { text })}`),
      ...(missing && missing.open > 0
        ? [t("cli.missing", { count: missing.open, file: { code: missing.file } })]
        : []),
      ...(missing?.unchecked ? [t("cli.unchecked", { count: missing.unchecked })] : []),
    ]);
  }
  return result === "error" || (values.strict && result === "warning") ? 1 : 0;
}

/** モデルのファイルを、画面の保存と同じ形に整える。利用者のファイルを書き換える、ただ 1 つのコマンド */
async function formatCommand(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { stdout, t } = terminal;
  const { values, file } = read(args, {
    check: { type: "boolean", default: false },
    format: { type: "string", default: "text" },
  });
  const format = choice("--format", values.format, ["text", "json"]);
  if (!isModelName(file)) fail(message("cli.modelName"));
  await checkFile(file);
  // 書くのはリンクの先なので、そちらの名前も確かめる
  const real = await realpath(file);
  if (!isModelName(real)) fail(message("cli.linkTargetName"));
  const store = new ModelStore(real);
  const name = basename(file);
  const before = (await store.readContent()) ?? fail(message("cli.cannotOpen", { file: name }));
  const { text, same, version } = formatted(before.content, file, invalidIn(format, terminal));
  if (!same && !values.check) {
    await store.write(text, before.revision).catch((e) => {
      const code = codeOf(e);
      if (!(e instanceof ConflictError) && code === undefined) throw e;
      const reason = e instanceof ConflictError ? e.text : (fileProblem(e) ?? unexpectedIn(code as string));
      fail(message("cli.formatFailed", { file: name, reason }));
    });
  }
  const result = same ? "unchanged" : values.check ? "wouldChange" : "changed";
  if (format === "json") {
    stdout(safeJson({ outputVersion: 1, result, file: name, ...(version && { formatVersion: version }) }));
  } else {
    print(stdout, [
      t(
        ({ unchanged: "cli.unchanged", wouldChange: "cli.wouldChange", changed: "cli.changed" } as const)[
          result
        ],
        { file: name },
      ),
      ...(version ? [`  - ${t(values.check ? "cli.versionWrong" : "cli.versionFixed", version)}`] : []),
    ]);
  }
  return result === "wouldChange" ? 1 : 0;
}

/** 整えられないモデルなら、JSON で知らせてから止まる */
function formatted(content: Buffer, path: string, invalid: Invalid): ReturnType<typeof formatModel> {
  try {
    return formatModel(content);
  } catch (e) {
    if (e instanceof ModelFileError) invalid(e, path);
    throw e;
  }
}

/** モデルの一部だけを読む。--table がなければ一覧 */
async function show(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { stdout, t } = terminal;
  const { values, file } = read(args, {
    table: { type: "string", multiple: true, default: [] },
    around: { type: "string" },
    format: { type: "string", default: "text" },
  });
  const format = choice("--format", values.format, ["text", "json"]);
  const around = values.around ?? "0";
  if (!/^\d+$/.test(around)) fail(message("cli.aroundNumber"));
  // どれだけ大きくても、つながるものがなくなれば止まる
  const steps = Math.min(Number(around), Number.MAX_SAFE_INTEGER);
  if (values.around !== undefined && values.table.length === 0) fail(message("cli.aroundAlone"));
  const { model, text } = await readOrReport(file, invalidIn(format, terminal));
  const name = basename(file);
  const json = (value: object) => safeJson({ outputVersion: 1, result: "ok", file: name, ...value });
  if (values.table.length === 0) {
    const listing = listModel(model);
    stdout(format === "json" ? json(listing) : writeListing(listing, name, t));
    return 0;
  }
  const { found, missing } = findNames(model, values.table);
  if (missing.length > 0) {
    // 名前は、どこまでが名前か分かるように、引用符で囲む
    const lines = missing.map(({ name, near }) =>
      near.length === 0
        ? message("cli.noItem", { name: JSON.stringify(name) })
        : message("cli.noItemNear", {
            name: JSON.stringify(name),
            near: near.map((n) => JSON.stringify(n)),
          }),
    );
    fail(...lines, message("cli.showList"));
  }
  const excerpt = excerptOf(model, serializeModel(model) === text, found, steps);
  stdout(format === "json" ? json(excerpt.value) : writeExcerpt(excerpt, name, `${COMMAND} format`, t));
  return 0;
}

async function ddl(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { values, file } = read(args, { output: { type: "string" } });
  const { model } = await readModel(file);
  // 読めないまま DDL を出すと、抜けている定義があることに気づけない
  const record = await readNotImported(file);
  if ("unread" in record) fail(record.unread);
  if (hasErrors(model, "DDL", terminal)) return 1;
  const { found } = record;
  await writeSql(withNotice(generateDdl(model), noticeLines(found, model)), values.output, terminal);
  const { stderr, t } = terminal;
  if (values.output !== undefined) print(stderr, [t("cli.written", { file: basename(values.output) })]);
  const { open = 0, unchecked = 0 } = found ? countsOf(found, model, record.file) : {};
  if (open > 0) print(stderr, [t("cli.ddlMissing", { count: open })]);
  if (unchecked > 0) print(stderr, [t("cli.unchecked", { count: unchecked })]);
  return 0;
}

/** 設計にエラーがあれば、理由を出して true を返す */
function hasErrors(model: Model, what: "DDL" | "SQL", { stderr, t }: Terminal): boolean {
  const errors = checkDesign(model, t.language).filter((i) => i.severity === "error");
  if (errors.length === 0) return false;
  print(stderr, [
    t("cli.designErrors", { count: errors.length, what }),
    ...errors.map((i) => `  - ${i.message}`),
  ]);
  return true;
}

async function writeSql(text: string, path: string | undefined, { stdout }: Output): Promise<void> {
  if (path === undefined) {
    if (hasCommands(text)) {
      fail(message("cli.unsafeOutput"));
    }
    stdout(text);
    return;
  }
  // モデルを指すリンクにも書かない
  const target = await realpath(path).catch(() => path);
  if ([path, target].some((p) => p.endsWith(".kasasagi.json"))) fail(message("cli.outputIsModel"));
  await writeFile(path, text).catch((e: NodeJS.ErrnoException) =>
    fail(message("cli.outputFailed", { code: String(e.code) })),
  );
}

/** DB をモデルに合わせる SQL。安全な変更と、指定された変更だけを出し、ほかは理由を書く。DB には流さない */
async function alter(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { stdout, stderr, t } = terminal;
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
  ignoreLocalDb(values, terminal);
  const format = choice("--format", values.format, ["text", "json"]);
  const { model: mine } = await readOrReport(file, invalidIn(format, terminal));
  if (mine.database !== "postgresql") {
    fail(message("cli.alterDatabase", { database: dialectOf(mine).label }));
  }
  if (!values.db) fail(message("cli.alterNeedsDb"));
  if (hasErrors(mine, "SQL", terminal)) return 1;
  const schema = values.schema ?? mine.schema ?? "public";
  const { facts, ...found } = await importForAlter({ name: mine.name, schema, connection: { tls: "" } });
  const now: Other = { ...found, theirs: { kind: "database", database: "postgresql", schema } };
  if (refusal(now) !== undefined) {
    fail(message("cli.alterEmpty"));
  }
  const renames = readRenames(values.rename, mine, now.model);
  const include = new Set(values.include.map(normalId));
  const alteration = planAlter(mine, now, facts, { renames, include });
  refuseProblems(alteration);
  const { sql, summary } = writeAlteration(alteration, {
    transaction: !values["no-transaction"],
    guide: documentUrl(t.language === "ja" ? "docs/safe-changes.md" : "docs/en/safe-changes.md"),
    language: t.language,
  });
  const needless = [...include].filter((id) => alteration.verdicts.get(id) === "safe");
  for (const id of needless) print(stderr, [t("cli.includeNotNeeded", { id })]);
  if (format === "json") {
    // JSON は見えない文字を番号で書くので、そのまま画面に出せる
    if (values.output !== undefined) await writeSql(sql, values.output, terminal);
    stdout(safeJson(alterationJson(alteration, sql, basename(file), t.language)));
    return alteration.omitted.length > 0 ? 3 : 0;
  }
  await writeSql(sql, values.output, terminal);
  const { name } = mine;
  print(stderr, [
    values.output === undefined
      ? t("cli.alterShown", { name })
      : t("cli.alterWritten", { name, file: basename(values.output) }),
    "",
  ]);
  stderr(summary);
  return alteration.omitted.length > 0 ? 3 : 0;
}

/** 指定された変更を 1 つでも SQL にできなければ、一部だけの SQL を流さないように、何も出さない */
function refuseProblems({ problems }: Alteration): void {
  if (problems.length === 0) return;
  const lines = problems.flatMap(({ id, reason, needs }): Line[] => {
    const options = needs.map(includeOption).join(" ");
    return [
      { indent: "  - ", text: message("common.at", { place: id, text: reason }) },
      ...(options === "" ? [] : [{ indent: "      ", text: message("cli.includeTogether", { options }) }]),
    ];
  });
  fail(message("cli.alterProblems"), ...lines);
}

async function compareCommand(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { stdout, stderr, t } = terminal;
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
  ignoreLocalDb(values, terminal);
  const format: Format = choice("--format", values.format, ["text", "json", "markdown"]);
  const ignore = values.ignore.map((i) => choice<Ignored>("--ignore", i, ["description", "order"]));
  if (values.db === (values.with !== undefined)) fail(message("cli.oneSource"));
  if (values.schema !== undefined && !values.db) fail(message("cli.schemaAlone"));

  const invalid = invalidIn(format, terminal);
  const { model: mine } = await readOrReport(file, invalid);
  // 同じモデルなら、どのリンクから開いても同じ記録を使う
  const reviewedPath = values.reviewed ?? reviewedPathOf(await followLinks(file));
  const store = new ModelStore(reviewedPath);
  // 読めない記録を「ない」ことにすると、書き足したときに消してしまう。DB につなぐ前に確かめる
  const recorded = await readReviewed(store, values.reviewed !== undefined && values.accept.length === 0);

  const other =
    values.with === undefined
      ? await fromDatabase(mine, values.schema)
      : await fromFile(mine, values.with, invalid);
  const renames = readRenames(values.rename, mine, other.model);
  const found = compareWith(mine, other, renames);
  const items = itemsIn(found);
  const accepted = values.accept.map((id) => {
    const item = items.find((i) => i.id === id);
    if (!item) return fail(message("cli.unknownAccept", { id }));
    // 見えていないものを確認済みにすると、本当に消えたときに気づけない
    if (!canReview(item)) return fail(message("cli.hiddenAccept", { id }));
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
        fail(
          e instanceof ConflictError ? e.text : message("cli.reviewsNotWritten", { code: String(e.code) }),
        ),
      );
    print(stderr, [t("cli.reviewsAdded", { file: basename(reviewedPath), count: accepted.length })]);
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
  stdout(formatReport(report, format, t.language));
  return { same: 0, different: 1, review: 3 }[report.result] as ExitCode;
}

async function readReviewed(
  store: ModelStore,
  required: boolean,
): Promise<{ value: Reviewed; revision: string | null }> {
  const found = await store
    .read()
    .catch((e: NodeJS.ErrnoException) =>
      fail(e instanceof ModelFileError ? e.text : message("cli.reviewsNotOpened", { code: String(e.code) })),
    );
  if (found === null) {
    if (required) fail(message("cli.reviewsMissing", { file: store.fileName }));
    return { value: NOTHING_REVIEWED, revision: null };
  }
  const value = parseReviewed(found.text) ?? fail(message("server.badReviews", { file: store.fileName }));
  return { value, revision: found.revision };
}

async function fromDatabase(mine: Model, given: string | undefined): Promise<Other> {
  const { database } = mine;
  if (database === "sqlite" || database === "bigquery") {
    fail(message("cli.useWith", { database: dialectOf(mine).label }));
  }
  return readable(await readDatabase(mine, given));
}

/** 環境変数で指定された DB の定義を読む。compare と import で、接続の仕方を同じにする */
async function readDatabase(
  mine: Pick<Model, "database" | "name" | "schema">,
  given: string | undefined,
): Promise<Other> {
  const { database } = mine;
  const usesSchema = database === "postgresql";
  if (given !== undefined && !usesSchema) {
    fail(message("cli.schemaDatabase"));
  }
  const schema = given ?? mine.schema ?? "public";
  // 認証局の証明書を指定しているなら、必ず確かめる。PostgreSQL は、つなぐときに環境変数で決める
  const tls = !usesSchema && process.env.MYSQL_SSL_CA ? "verify" : "";
  const found = await importModel({ database, name: mine.name, schema, connection: { tls } });
  return { ...found, theirs: { kind: "database", database, ...(usesSchema ? { schema } : {}) } };
}

/** 見えるテーブルがなければ、比べずに止まる */
function readable(other: Other): Other {
  const refused = refusal(other);
  return refused === undefined ? other : fail(refused);
}

async function fromFile(mine: Model, path: string, invalid: Invalid): Promise<Other> {
  await checkFile(path);
  const { database, name } = mine;
  const content = await readFile(path);
  try {
    return readable(await readOther(database, name, [new File([content], basename(path))]));
  } catch (e) {
    throw whyUnreadable(e, content, path, invalid);
  }
}

/** 相手のファイルを読めなかった理由。書き出した定義として読もうとしたものが、壊れたモデルか別の JSON なら、そう知らせる */
function whyUnreadable(e: unknown, content: Buffer, path: string, invalid: Invalid): unknown {
  const named = isModelName(path);
  // これらの文には、ファイルの中身が入る
  const quotes = e instanceof ModelFileError ? named : isKey(e, "source.sqliteBadSql");
  if (!named && !quotes && !(e instanceof ModelFileError)) return e;
  try {
    // モデルではないと分かっているファイルでは、別の JSON かだけを見る。文字コードは問わない
    if (named || e instanceof ModelFileError) readModelFile(content);
    else parseModel(content.toString("utf8"));
  } catch (found) {
    if (!(found instanceof ModelFileError)) return e;
    const isModel = found.raw !== undefined;
    const isJson = found.position === undefined;
    if (isModel || named) invalid(found, path);
    return isModel || (isJson ? quotes : named) ? found : e;
  }
  return e;
}
const isKey = (e: unknown, key: Message["key"]): boolean =>
  e instanceof ImportError && typeof e.text === "object" && "key" in e.text && e.text.key === key;

/** DB や、DB から書き出したファイルから、新しいモデルを作る。今あるファイルは、どんなときも書き換えない */
async function importCommand(args: string[], terminal: Terminal): Promise<ExitCode> {
  const { stdout, t } = terminal;
  const { values, file } = read(args, {
    database: { type: "string" },
    db: { type: "boolean", default: false },
    "local-db": { type: "boolean", default: false },
    from: { type: "string", multiple: true, default: [] },
    schema: { type: "string" },
    format: { type: "string", default: "text" },
  });
  ignoreLocalDb(values, terminal);
  const format = choice("--format", values.format, ["text", "json"]);
  if (values.database === undefined) fail(message("cli.importDatabase", { values: DATABASES }));
  const database = choice("--database", values.database, DATABASES);
  const [from, ...more] = values.from;
  if (values.db === (from !== undefined)) fail(message("cli.importSource"));
  // 読まないファイルを、黙って落とさない
  if (more.length > 0) fail(message("cli.manyFrom"));
  if (values.schema !== undefined && !values.db) fail(message("cli.schemaAlone"));
  const { label, importing } = dialectOf({ database });
  if (values.db && !importing.connection) fail(message("cli.useFrom", { database: label }));
  if (from !== undefined && !importing.file) fail(message("cli.useDb", { database: label }));

  if (!isModelName(file)) fail(message("cli.modelName"));
  const fileName = basename(file);
  const name = fileName.slice(0, -SUFFIX.length) || "model";
  // 使えない名前なら、読む前に止まる
  parseModel(serializeModel(emptyModel(name, database)));
  await checkNew(file);
  // 前の記録に混ぜると、どの DB のものか分からなくなる
  const recordPath = notImportedPathOf(file);
  const recordFile = basename(recordPath);
  const isRecordTaken = () => isTaken(recordPath).catch((e) => whyNotCreated(file, e));
  const taken = () => notCreated(file, message("server.notImportedTaken", { file: recordFile }));
  if (await isRecordTaken()) taken();

  const found =
    from === undefined
      ? await readDatabase({ database, name }, values.schema)
      : await readExported(database, name, from);
  // 画面では、空の図を見た人が、保存するかを決める。ここでは、空のファイルを残さずに止まる
  if (refusal(found) !== undefined) notCreated(file, message("cli.importNothing"), missingLines(found, t));
  const text = serializeModel(found.model);
  // 読めないファイルは作らない
  parseModel(text);
  // 知らせを作るところで失敗しても、ファイルだけが残らないように、先に作っておく
  const items = itemsFrom(found.model, found.skipped);
  const named = items.length > 0 ? recordFile : undefined;
  const report = reportImport(found, fileName, t, named);
  const said = format === "json" ? safeJson(report) : writeImport(found, fileName, t, named);
  // 記録を先に作る。間で止まっても、取り込めなかったものを知らせないモデルは残らない
  const recorded = serializeNotImported({ formatVersion: 1, database, notImported: items });
  /** モデルを作れなかったら、記録も残さない。消すのは、自分で作ったものだけ */
  const removeRecord = () => {
    try {
      if (!isSame(file, text) && isSame(recordPath, recorded)) rmSync(recordPath);
    } catch {
      // 残っていれば、次の import が、先にあることを知らせる
    }
  };
  let cleaned = () => {};
  if (named !== undefined) {
    // 置いてから登録すると、その間に止められたとき、記録だけが残る
    cleaned = onExit(removeRecord);
    await new ModelStore(recordPath).write(recorded, null).catch(async (e) => {
      cleaned();
      if (e instanceof ConflictError || (await isRecordTaken())) taken();
      whyNotCreated(file, e);
    });
  }
  try {
    await writeNew(file, text);
  } catch (e) {
    if (named !== undefined) removeRecord();
    throw e;
  } finally {
    cleaned();
  }
  stdout(said);
  return report.result === "review" ? 3 : 0;
}

/** DB のファイルか、DB から書き出した定義を読む */
async function readExported(database: Database, name: string, path: string): Promise<Other> {
  if (isModelName(path)) fail(message("cli.fromModel"));
  await checkFile(path);
  const file = basename(path);
  const found = await importFiles(database, name, [new File([await readFile(path)], file)]);
  return { ...found, theirs: { kind: "file", database, file } };
}

/** 同じ名前のものがあるか。先のないリンクも、あるとみなす */
const isTaken = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    (e) => {
      if (codeOf(e) === "ENOENT" || codeOf(e) === "ENOTDIR") return false;
      throw e;
    },
  );

/** 中身が text と同じファイルがあるか */
function isSame(path: string, text: string): boolean {
  try {
    return readFileSync(path, "utf8") === text;
  } catch {
    return false;
  }
}

const notCreated = (path: string, reason: Text, more: readonly Line[] = []): never =>
  fail(message("cli.importFailed", { file: basename(path), reason }), ...more);
/** ファイルを扱えなかったことを、理由にして止まる */
function whyNotCreated(path: string, e: unknown): never {
  const code = codeOf(e);
  if (code === undefined) throw e;
  return notCreated(path, fileProblem(e) ?? unexpectedIn(code));
}

/** 新しいファイルを作れる場所か。読むのに時間がかかるので、DB につなぐ前に確かめる */
async function checkNew(path: string): Promise<void> {
  const taken = await isTaken(path).catch((e) => whyNotCreated(path, e));
  if (taken) notCreated(path, message("cli.importTaken"));
  const folder = await stat(dirname(path)).catch(() => undefined);
  if (!folder?.isDirectory()) notCreated(path, message("cli.importNoFolder"));
  await access(dirname(path), constants.W_OK | constants.X_OK).catch((e) => whyNotCreated(path, e));
}

/** 書く直前にも確かめる。そのあとに同じ名前のものができても、置くところで断る */
async function writeNew(path: string, text: string): Promise<void> {
  await checkNew(path);
  await new ModelStore(path).write(text, null).catch(async (e) => {
    if (e instanceof ConflictError || (await isTaken(path).catch(() => false)))
      notCreated(path, message("cli.importTaken"));
    whyNotCreated(path, e);
  });
}

/** 手引きの文書の、ほかの言語への案内の行。コマンドの出力には要らない */
const OTHER_LANGUAGES = /^(?:\[English\]|\*\*English\*\*).*\n\n/m;
/** エージェント向けの手引き。モデルは要らず、文書のファイルを読んで出すだけ */
async function guide(args: string[], { stdout, t }: Terminal): Promise<ExitCode> {
  if (argumentsOf(args, {}).positionals.length > 0) misused(message("cli.guideAlone"));
  stdout((await readFile(guideFile(t.language), "utf8")).replace(OTHER_LANGUAGES, ""));
  return 0;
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

const renameKept = (name: string): Message => message("cli.renameKept", { name });
function readRenames(given: readonly string[], mine: Model, theirs: Model): Renames {
  const tables = new Map<string, string>();
  const columns = new Map<string, Map<string, string>>();
  const pairs = given.map((text) => {
    const at = text.match(/^(?:"(?:[^"\\]|\\.)*"|[^"=])*(?==)/)?.[0].length ?? -1;
    const [from, to] = at < 0 ? [] : [readPath(text.slice(0, at)), readPath(text.slice(at + 1))];
    if (!from || !to || from.length !== to.length || from.length > 2) {
      return fail(message("cli.renameForm", { text }));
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
    if (!left.includes(from)) fail(message("cli.renameNotMine", { text }));
    if (!right.includes(to)) fail(message("cli.renameNotTheirs", { text }));
    if (map.has(from) || [...map.values()].includes(to)) fail(message("cli.renameTwice", { text }));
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
  if (kept !== undefined) fail(renameKept(kept));
  for (const { text, from, to } of pairs) {
    if (from.length !== 2) continue;
    const [table, column] = from as [string, string];
    const [other, target] = to as [string, string];
    const name = tables.get(table) ?? table;
    if (other !== table && other !== name) fail(message("cli.renameTables", { text }));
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
      fail(renameKept(remaining));
    }
  }
  return { tables, columns };
}
