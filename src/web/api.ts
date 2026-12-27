// サーバーとのやり取り。
import type { Other } from "../core/compare/evaluate.ts";
import type { ConnectionForm, Skipped } from "../core/dialects/dialect.ts";
import type { FileIssue } from "../core/file.ts";
import type { Database, Model } from "../core/model.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly issues: FileIssue[];
  constructor(status: number, message: string, issues: FileIssue[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
  }
}

/** 読み直しても使えるよう、token をタブの一時的な保存領域に置く。タブを閉じると消える */
const KEY = "kasasagi.token";
let token = "";
try {
  token = sessionStorage.getItem(KEY) ?? "";
} catch {
  // 保存を禁じているブラウザでは、読み直したら URL から開き直してもらう
}

function keep(value: string): void {
  token = value;
  try {
    sessionStorage.setItem(KEY, value);
  } catch {
    // 開いている間は使える
  }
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
    if (token === "") throw e;
  }
}
let entered = enter();
// 失敗は、次の要求のときに知らせる
entered.catch(() => undefined);

/** 開いているタブに新しい URL を貼ると、# 以降だけが変わり、画面は読み直されない。token だけを入れ替え、編集を残す */
export function onEnter(done: () => void): () => void {
  const listen = () => {
    if (location.hash.length < 2) return;
    entered = enter();
    entered.then(done, done);
  };
  window.addEventListener("hashchange", listen);
  return () => window.removeEventListener("hashchange", listen);
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  await entered;
  return send(method, path, body);
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        "x-kasasagi-token": token,
        // ファイルを送るときの形式は、ブラウザが決める
        ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "サーバーにつながりません。kasasagi が起動しているか確認してください");
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: FileIssue[] };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `エラー(${res.status})`, data.issues);
  return data as T;
}

export interface OpenedFile {
  fileName: string;
  revision: string | null;
  model: Model;
  /** 新しいファイルで、DB の種類を選んでいない */
  undecided: boolean;
}

export const openModel = () => call<OpenedFile>("GET", "api/model");

export const saveModel = (model: Model, baseRevision: string | null) =>
  call<{ revision: string }>("PUT", "api/model", { model, baseRevision });

export interface Imported {
  model: Model;
  skipped: Skipped[];
  /** 権限が足りず、見えていないものがあるかもしれない */
  partial?: true;
}

export const importModel = (database: Database, connection: ConnectionForm, schema: string, name: string) =>
  call<Imported>("POST", "api/import", { database, connection, schema, name });

function formOf(database: Database, files: Iterable<File>, name: string): FormData {
  const form = new FormData();
  form.set("database", database);
  form.set("name", name);
  for (const file of files) form.append("file", file);
  return form;
}

export const importFiles = (database: Database, files: Iterable<File>, name: string) =>
  call<Imported>("POST", "api/import/files", formOf(database, files, name));

/** 比べる相手のファイル。別のモデルでも、DB から書き出した定義でもよい */
export const readOther = (database: Database, files: Iterable<File>, name: string) =>
  call<Other>("POST", "api/compare/files", formOf(database, files, name));

/** 確認済みの記録 */
export interface Reviews {
  fileName: string;
  revision: string | null;
  reviewed: { id: string; fingerprint: string; memo: string }[];
}

export const loadReviews = () => call<Reviews>("GET", "api/reviewed");

/** 1 件を確認済みにする。fingerprint が null なら、記録から外す */
export const putReview = (id: string, fingerprint: string | null, baseRevision: string | null) =>
  call<Reviews>("PUT", "api/reviewed", { id, fingerprint, baseRevision });
