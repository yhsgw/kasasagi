// サーバーとのやり取り。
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

/** 起動時の URL の # 以降にある合言葉。# 以降はサーバーにも他サイトにも送られない */
const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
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
}

export const importModel = (database: Database, connection: ConnectionForm, schema: string, name: string) =>
  call<Imported>("POST", "api/import", { database, connection, schema, name });

export function importFiles(database: Database, files: Iterable<File>, name: string): Promise<Imported> {
  const form = new FormData();
  form.set("database", database);
  form.set("name", name);
  for (const file of files) form.append("file", file);
  return call("POST", "api/import/files", form);
}
