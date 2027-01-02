// サーバーとのやり取り。
import type { Other } from "../core/compare/evaluate.ts";
import type { ConnectionForm, Skipped } from "../core/dialects/dialect.ts";
import { receivedNotes } from "../core/dialects/note-text.ts";
import type { NoteCode } from "../core/dialects/notes.ts";
import type { FileIssue } from "../core/file.ts";
import type { Database, Model } from "../core/model.ts";
import {
  checkNotImported,
  isUnread,
  type NotImported,
  type RecordChange,
  type Unread,
} from "../core/not-imported.ts";
import { message, type Text, TextError } from "../i18n/message.ts";
import { receivedText } from "../i18n/received.ts";
import { jsonBody } from "./json-body.ts";
import { askToken, markOffer, offerToken } from "./tabs.ts";

export class ApiError extends TextError {
  readonly status: number;
  readonly issues: FileIssue[];
  /** 断られた理由の種類。token(使えない token)、unknown(開かれていない番号)、place(開けない場所)、name(使えない名前) */
  readonly code: string | undefined;
  constructor(status: number, text: Text, issues: FileIssue[] = [], code?: string) {
    super(text);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
    this.code = code;
  }
}

/** 読み直しても使えるよう、token と、開いているモデルの場所を、タブの一時的な保存領域に置く。タブを閉じると消える */
const [TOKEN, PLACE] = ["kasasagi.token", "kasasagi.place"];
function load(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    // 保存を禁じているブラウザでは、読み直したら URL から開き直してもらう
    return null;
  }
}
function store(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // 開いている間は使える
  }
}

let token = load(TOKEN) ?? "";
/** 今のサーバーが受け付けた token か。起動し直すと、次に断られるまでは分からない */
let accepted = false;
/** 断られたと分かっている token。裏で送る要求では、二度と使わない */
let refused: string | undefined;
function accept(value: boolean): void {
  accepted = value;
  markOffer();
}
function keep(value: string): void {
  token = value;
  accept(false);
  store(TOKEN, value);
}
offerToken(() => (accepted ? token : undefined));

const isRefused = (e: unknown) => e instanceof ApiError && e.code === "token";

/** ほかのタブが持っている token のうち、今のサーバーが受け付けるものに替える */
let asking: Promise<boolean> | undefined;
function borrow(): Promise<boolean> {
  asking ??= askToken(async (given) => {
    if (given === token) return false;
    try {
      await send("GET", "api/start", undefined, given);
    } catch {
      return false;
    }
    keep(given);
    accept(true);
    return true;
  }).finally(() => {
    asking = undefined;
  });
  return asking;
}

/**
 * URL の # 以降にある token か、一度だけ使える合言葉(code)を受け取り、URL から消す。
 * # 以降は、サーバーにもほかのサイトにも送られない
 */
async function enter(): Promise<void> {
  const given = new URLSearchParams(location.hash.slice(1));
  const [pasted, code] = [given.get("token"), given.get("code")];
  if (pasted === null && code === null) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (pasted !== null) return keep(pasted);
  try {
    keep((await send<{ token: string }>("POST", "api/enter", { code })).token);
  } catch (e) {
    // 使えているタブに古い URL を貼っただけなら、そのまま使い続ける
    if (token === "" && !(await borrow())) throw e;
  }
}
let entered = enter();
// 失敗は、次の要求のときに知らせる
entered.catch(() => undefined);

/** 開いているタブの URL に # 以降だけを足すと、画面は読み直されない。token だけを入れ替え、編集を残す */
export function onEnter(done: () => void): () => void {
  const listen = () => {
    if (location.hash.length < 2) return;
    entered = enter();
    entered.then(done, done);
  };
  window.addEventListener("hashchange", listen);
  return () => window.removeEventListener("hashchange", listen);
}

/**
 * 保存していない編集の控えのやりとりで、答えを待つ長さ(ミリ秒)。返らないまま待ち続けると、あとの編集の控えも送れない。
 * いちばん大きなモデルでも数秒で終わるので、正しく進んでいるものは途中でやめない
 */
const LIMIT = 60_000;

/** 裏で送る。利用者が何かしたときと違い、token をほかのタブからもらわない。断られたら、替わるまで何も送らない */
async function callQuietly<T>(method: string, path: string, body?: unknown): Promise<T> {
  await entered;
  if (token === "" || token === refused)
    throw new ApiError(403, message("api.failed", { status: 403 }), [], "token");
  return send(method, path, body, token, LIMIT);
}

async function call<T>(method: string, path: string, body?: unknown, limit?: number): Promise<T> {
  await entered;
  if (token === "") await borrow();
  try {
    return await send(method, path, body, token, limit);
  } catch (e) {
    // 起動し直されて token が変わったら、新しい方を持っているタブからもらう
    if (!isRefused(e) || !(await borrow())) throw e;
    return send(method, path, body, token, limit);
  }
}
/** 答えが返らなければ、つながらないときと同じように失敗する */
const callInTime = <T>(method: string, path: string, body?: unknown) => call<T>(method, path, body, LIMIT);

/** ファイルか、先に JSON にしておいたもの */
function isReady(body: unknown): body is FormData | Blob {
  return body instanceof FormData || body instanceof Blob;
}

async function send<T>(
  method: string,
  path: string,
  body?: unknown,
  key = token,
  limit?: number,
): Promise<T> {
  let res: Response;
  const stop = new AbortController();
  const timer = limit === undefined ? undefined : setTimeout(() => stop.abort(), limit);
  try {
    res = await fetch(path, {
      method,
      signal: stop.signal,
      headers: {
        "x-kasasagi-token": key,
        // ファイルを送るときの形式は、ブラウザが決める
        ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: isReady(body) ? body : JSON.stringify(body) }),
    });
  } catch {
    clearTimeout(timer);
    throw new ApiError(0, message("api.offline"));
  }
  const found = await res.json().catch(() => ({}));
  clearTimeout(timer);
  // 答えの途中で切れた
  if (stop.signal.aborted) throw new ApiError(0, message("api.offline"));
  const data = found as {
    error?: unknown;
    issues?: unknown;
    code?: unknown;
  };
  if (!res.ok) {
    const code = typeof data.code === "string" ? data.code : undefined;
    if (code === "token" && key === token) {
      refused = key;
      accept(false);
    }
    const text =
      data.error === undefined ? message("api.failed", { status: res.status }) : receivedText(data.error);
    throw new ApiError(res.status, text, receivedIssues(data.issues), code);
  }
  if (key === token && path !== "api/enter") {
    refused = undefined;
    accept(true);
  }
  return data as T;
}

const receivedIssues = (raw: unknown): FileIssue[] =>
  (Array.isArray(raw) ? raw : []).map((issue) => ({
    path: receivedText(issue?.path),
    message: receivedText(issue?.message),
  }));

/** 起動のときに渡されたもの */
export interface Start {
  /** 渡したフォルダのほかは開けない */
  container: boolean;
  /** 初めに中を見せるフォルダ */
  folder: string | null;
  /** 2 つ以上渡されたときの一覧 */
  given: (
    | { kind: "folder"; place: string; label: string }
    | { kind: "file"; place: string; label: string; id: string; isNew: boolean }
  )[];
  /** 1 つのモデルに決まるとき、その番号 */
  open?: string;
}
export const loadStart = () => call<Start>("GET", "api/start");

export interface Listed {
  place: string;
  label: string;
  parent: string | null;
  folders: { name: string; place: string }[];
  models: { name: string; id: string }[];
  more: boolean;
  /** 新しいモデルを作れるか */
  writable: boolean;
}
export const browse = (place: string) => call<Listed>("POST", "api/browse", { place });

/** 新しいモデルの番号を決める。ファイルは、最初に保存したときにできる */
export const createModel = (folder: string, name: string) =>
  call<{ id: string; fileName: string }>("POST", "api/create", { folder, name });

export interface Recent {
  recent: { name: string; folder: string; id: string }[];
  /** 今は開けないものも含めて、記録があるか */
  any: boolean;
}
export const loadRecent = () => call<Recent>("GET", "api/recent");
export const clearRecent = () => call<Recent>("DELETE", "api/recent");

/** 開いているモデル。場所は、サーバーを起動し直したあとに、もう一度開いてもらうために使う */
export interface Target {
  id: string;
  place?: string | undefined;
}

export function rememberPlace(target: Target): void {
  store(PLACE, JSON.stringify({ id: target.id, place: target.place }));
}
/** 読み直したタブが覚えている場所。新しいタブや複製には元のタブのものが写るので、番号が同じときだけ使う */
export function recallPlace(id: string): string | undefined {
  try {
    const saved = JSON.parse(load(PLACE) ?? "null");
    return saved?.id === id && typeof saved.place === "string" ? saved.place : undefined;
  } catch {
    return undefined;
  }
}

/** missing は、編集が残っているタブから使うとき。ファイルがなくなっていても、開き直してもらう */
async function ofModel<T>(
  target: Target,
  method: string,
  path: string,
  missing: boolean,
  body?: unknown,
  ask = call,
) {
  const send = (id: string) => ask<T>(method, `api/models/${encodeURIComponent(id)}/${path}`, body);
  try {
    return await send(target.id);
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "unknown") || target.place === undefined) throw e;
    const { id } = await ask<{ id: string }>("POST", "api/open", { place: target.place, missing });
    return send(id);
  }
}

export interface OpenedFile {
  id: string;
  place: string;
  /** フォルダの場所の、~ を使った短い書き方 */
  folder: string;
  fileName: string;
  revision: string | null;
  model: Model;
  /** 新しいファイルで、DB の種類を選んでいない */
  undecided: boolean;
  /** 一度はあったファイルが、なくなっている */
  gone: boolean;
}

export const openModel = (target: Target, missing = true) =>
  ofModel<OpenedFile>(target, "GET", "model", missing);

/**
 * 今のファイルの版。開いてから変わったかを、中身を読まずに確かめる。
 * 裏で繰り返し呼ぶので、利用者が何かしたときと違い、token をほかのタブからもらうことも、モデルを開き直すことも
 * しない。サーバーが token を受け付けると分かっているときだけたずね、そうでなければ undefined を返す。
 * 起動し直されて断られたら、次に保存するか読み込むまで、何も送らない
 */
export async function loadRevision({ id }: Target): Promise<{ revision: string | null } | undefined> {
  if (!accepted) return undefined;
  return send("GET", `api/models/${encodeURIComponent(id)}/revision`);
}

/** 画面の控えの番号と、そのうち、今の内容より新しくないと分かっているものの番号 */
export interface Progress {
  edit: string;
  count: number;
}
/** モデルと一緒に、取り込めなかった定義の記録を変える。fresh は、新しいファイルに写すとき */
export type SavedChange = RecordChange & { fresh?: true };
/** 保存できたら、サーバーが progress までの控えを消す。recordUnread は、記録を読めないので、変えなかったとき */
export const saveModel = (
  target: Target,
  model: Model,
  baseRevision: string | null,
  progress?: Progress,
  notImported?: SavedChange,
) =>
  ofModel<{ revision: string; recordUnread?: true }>(target, "PUT", "model", true, {
    ...{ model, baseRevision, notImported },
    ...progress,
  });

/** 前に保存しないまま閉じた編集 */
export interface Leftover {
  edit: string;
  /** 届いたばかりなので、ほかのブラウザで編集中かもしれない */
  recent: boolean;
}
export type KeptEdits = { version: string } & (
  | {
      editedAt: string;
      base: { revision: string | null; model: Model };
      model: Model;
      notImported?: RecordChange;
    }
  /** newer は、新しい版の kasasagi が残したもの。broken は、読めないもの */
  | { problem: "newer" | "broken" }
);

const unsavedPath = (edit: string) => `unsaved/${encodeURIComponent(edit)}`;
export const listUnsaved = (target: Target) =>
  ofModel<{ enabled: boolean; edits: Leftover[] }>(target, "GET", "unsaved", true, undefined, callInTime);
export const readUnsaved = (target: Target, edit: string) =>
  ofModel<KeptEdits>(target, "GET", unsavedPath(edit), true, undefined, callInTime);
/** 番号の大きいものほど新しい。base は、サーバーが覚えているものと同じなら省く */
export const keepUnsaved = async (
  target: Target,
  { edit, count }: Progress,
  model: Model,
  base: { revision: string | null; model: Model } | undefined,
  isUrgent: () => boolean,
  notImported?: RecordChange,
) => {
  const body = { count, model, notImported, ...(base && { base: base.model, baseRevision: base.revision }) };
  return ofModel<object>(target, "PUT", unsavedPath(edit), true, await jsonBody(body, isUrgent), callQuietly);
};
/** 残っていた編集の番号を、as に替える */
export const takeUnsaved = (target: Target, edit: string, as: string, version: string) =>
  ofModel<object>(target, "POST", `${unsavedPath(edit)}/take`, true, { as, version }, callInTime);
/** 開けるモデルの、残っている編集。新しい順 */
export interface LeftoverOf extends Leftover {
  id: string;
  name: string;
  folder: string;
  editedAt: string;
  /** ファイルが見つからない */
  missing: boolean;
}
export const loadLeftovers = () => call<{ edits: LeftoverOf[] }>("GET", "api/unsaved");
/** 利用者が捨てる。version は見せたときのもので、そのあとで変わっていたら消さない */
export const dropUnsaved = (target: Target, edit: string, version: string) =>
  ofModel<object>(target, "DELETE", unsavedPath(edit), true, { version }, callInTime);
/** 画面が、要らなくなった自分の控えを片付ける */
export const settleUnsaved = (target: Target, { edit, count }: Progress) =>
  ofModel<object>(target, "DELETE", unsavedPath(edit), true, { count }, callQuietly);

/** 新しいファイルに保存する。同じ名前のファイルがあれば、上書きせずに断る */
export async function saveNew(folder: string, name: string, model: Model, notImported: SavedChange) {
  const made = await createModel(folder, name);
  try {
    await saveModel({ id: made.id }, model, null, undefined, notImported);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 409)) throw e;
    throw new ApiError(409, message("api.taken", { file: made.fileName }));
  }
  return made;
}

export interface Imported {
  model: Model;
  skipped: Skipped[];
  /** 権限が足りず、見えていないものがあるかもしれない */
  partial?: true;
  /** partial でなくても、見えていないものがあるかもしれない種類。取り込めなかったものの記録にだけ使う */
  unsure?: NoteCode[];
}

const checked = <T extends { skipped: readonly Skipped[] }>(found: T): T => ({
  ...found,
  skipped: receivedNotes(found.skipped),
});

export const importModel = async (
  database: Database,
  connection: ConnectionForm,
  schema: string,
  name: string,
) => checked(await call<Imported>("POST", "api/import", { database, connection, schema, name }));

function formOf(database: Database, files: Iterable<File>, name: string): FormData {
  const form = new FormData();
  form.set("database", database);
  form.set("name", name);
  for (const file of files) form.append("file", file);
  return form;
}

export const importFiles = async (database: Database, files: Iterable<File>, name: string) =>
  checked(await call<Imported>("POST", "api/import/files", formOf(database, files, name)));

/** 比べる相手のファイル。別のモデルでも、DB から書き出した定義でもよい */
export const readOther = async (database: Database, files: Iterable<File>, name: string) =>
  checked(await call<Other>("POST", "api/compare/files", formOf(database, files, name)));

/** 確認済みの記録 */
export interface Reviews {
  fileName: string;
  revision: string | null;
  reviewed: { id: string; fingerprint: string; memo: string }[];
}

export const loadReviews = (target: Target) => ofModel<Reviews>(target, "GET", "reviewed", true);

/** 1 件を確認済みにする。fingerprint が null なら、記録から外す */
export const putReview = (
  target: Target,
  id: string,
  fingerprint: string | null,
  baseRevision: string | null,
) => ofModel<Reviews>(target, "PUT", "reviewed", true, { id, fingerprint, baseRevision });

/** 取り込めなかった定義の記録。found は、ファイルがなければ undefined */
export interface RecordFile {
  fileName: string;
  revision: string | null;
  found: NotImported | Unread | undefined;
}
type Received = Omit<RecordFile, "found"> & { found: NotImported | Unread | null };
/** 起動し直したサーバーのほうが新しいこともあるので、知らない種類がないかを確かめる */
const receivedRecord = ({ found, ...file }: Received): RecordFile => ({
  ...file,
  found: found === null ? undefined : isUnread(found) ? found : checkNotImported(found),
});
export const loadRecord = async (target: Target) =>
  receivedRecord(await ofModel<Received>(target, "GET", "not-imported", true));
/** すぐに書き換える。forget は、モデルにないテーブルのものだけを消す */
export const putRecord = async (
  target: Target,
  baseRevision: string | null,
  change: { id: string; handled: boolean } | { forget: string[] } | { set: RecordChange["set"] },
) =>
  receivedRecord(await ofModel<Received>(target, "PUT", "not-imported", true, { baseRevision, ...change }));
