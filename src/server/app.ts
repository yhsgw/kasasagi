// ローカルサーバー。画面の配信と、モデルファイルの読み書きだけを受け持つ。
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as z from "zod";
import { ModelFileError, parseModel, serializeModel, validateModel } from "../core/file.ts";
import { DATABASES, type Database, emptyModel } from "../core/model.ts";
import { ImportError, withoutConnection } from "./import/connection.ts";
import { importFiles, importModel } from "./import/index.ts";
import { readOther } from "./import/other.ts";
import {
  NOTHING_REVIEWED,
  parseReviewed,
  type Reviewed,
  ReviewRequest,
  reviewedPathOf,
  serializeReviewed,
  withoutReviewed,
  withReviewed,
} from "./reviewed.ts";
import { ConflictError, ModelStore } from "./store.ts";
import { same, type Ticket } from "./ticket.ts";

export interface AppOptions {
  store: ModelStore;
  /** 起動ごとに作る合言葉。URL の # 以降で画面に渡す */
  token: string;
  /** token に替えられる、一度だけ使える合言葉。ブラウザを自動で開くときだけある */
  ticket?: Ticket | undefined;
  /** ブラウザから見たポート番号 */
  publicPort: number;
  /** 新しいモデルの DB の種類。なければ、画面で選んでもらう */
  database?: Database | undefined;
  /** ビルド済みの画面の場所。開発時は Vite が配信するので省略する */
  webRoot?: string;
}

const ImportRequest = z.strictObject({
  database: z.enum(DATABASES),
  name: z.string(),
  schema: z.string(),
  connection: z.strictObject({
    host: z.string(),
    port: z.string(),
    database: z.string(),
    user: z.string(),
    password: z.string(),
    tls: z.enum(["", "off", "encrypt", "verify"]),
  }),
});

const EnterRequest = z.strictObject({ code: z.string() });

const MAX_BODY = 64 * 1024 * 1024;
/** DB のファイルを、そのまま受け取れる大きさ */
const MAX_FILES = 256 * 1024 * 1024;
/** DB から書き出したファイルを受け取るところ */
const FILE_PATHS = ["/api/import/files", "/api/compare/files"];

const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const fail = (c: Context, status: 400 | 403 | 409 | 413 | 422 | 500 | 502, error: string, more = {}) =>
  c.json({ error, ...more }, status);

const limitTo = (maxSize: number, message: string) =>
  bodyLimit({ maxSize, onError: (c) => fail(c, 413, message) });

export function createApp(options: AppOptions): Hono {
  const { store, token, publicPort, webRoot } = options;
  const hosts = new Set([`127.0.0.1:${publicPort}`, `localhost:${publicPort}`, `[::1]:${publicPort}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof ConflictError) return fail(c, 409, error.message);
    if (error instanceof ModelFileError) return fail(c, 422, error.message, { issues: error.issues });
    if (error instanceof ImportError) return fail(c, 502, error.message);
    // 詳しい内容は返さず、種類だけを記録する(要求の中身を記録に残さないため)
    const code = (error as NodeJS.ErrnoException).code;
    console.error(`エラー: ${error.name}${code ? ` (${code})` : ""}`);
    return fail(c, 500, `処理に失敗しました${code ? `(${code})` : ""}`);
  });

  app.use(async (c, next) => {
    // Host の確認は、悪意のあるサイトが、そのドメインを 127.0.0.1 に向ける攻撃への対策
    if (!hosts.has(c.req.header("host") ?? "")) return fail(c, 403, "この宛先からは使えません");
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
  });

  // token なしで呼べるのは、ここだけ。断る理由は、使用済み、時間切れ、まちがいのどれでも同じ文にする
  app.post("/api/enter", limitTo(1024, "データが大きすぎます"), async (c) => {
    c.header("Cache-Control", "no-store");
    if (!origins.has(c.req.header("origin") ?? "")) return fail(c, 403, "他のサイトからは使えません");
    const body = EnterRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, "要求の形が正しくありません");
    if (!options.ticket?.take(body.code)) {
      return fail(
        c,
        403,
        "ブラウザを自動で開いたときの URL は、1 回だけ、起動してから 60 秒の間だけ使えます。kasasagi を起動した端末に出ている、#token= の付いた URL を、このタブで開いてください",
      );
    }
    return c.json({ token });
  });

  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("origin");
    const changes = c.req.method !== "GET" && c.req.method !== "HEAD";
    if (origin === undefined ? changes : !origins.has(origin)) {
      return fail(c, 403, "他のサイトからは使えません");
    }
    if (!same(c.req.header("x-kasasagi-token") ?? "", token)) {
      return fail(
        c,
        403,
        "kasasagi を起動した端末に出ている、#token= の付いた URL を、このタブで開いてください。起動し直すと、前の URL は使えなくなります",
      );
    }
    await next();
    c.header("Cache-Control", "no-store");
  });

  const files = limitTo(MAX_FILES, "ファイルが大きすぎます。定義だけを書き出したファイルを使ってください");
  const others = limitTo(MAX_BODY, "データが大きすぎます");
  app.use("/api/*", (c, next) => (FILE_PATHS.includes(c.req.path) ? files : others)(c, next));

  app.get("/api/model", async (c) => {
    const file = await store.read();
    const name = store.fileName.replace(/\.kasasagi\.json$/, "") || "model";
    return c.json({
      fileName: store.fileName,
      revision: file?.revision ?? null,
      model: file ? parseModel(file.text) : emptyModel(name, options.database),
      undecided: !file && options.database === undefined,
    });
  });

  app.put("/api/model", async (c) => {
    const body = await readJson(c);
    const base = body?.baseRevision;
    if (base !== null && typeof base !== "string") return fail(c, 400, "要求の形が正しくありません");
    const text = serializeModel(validateModel(body?.model));
    return c.json({ revision: await store.write(text, base) });
  });

  app.post("/api/import", async (c) => {
    const body = ImportRequest.safeParse(await readJson(c));
    if (!body.success) return fail(c, 400, "要求の形が正しくありません");
    // 接続情報は、この処理の中だけで使う。保存も記録もせず、失敗の理由にも入れない
    try {
      return c.json(await importModel(body.data));
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      throw new ImportError(withoutConnection(e.message, body.data.connection));
    }
  });

  // 利用者が DB から書き出したファイル。読み終えたら捨てる
  app.post("/api/import/files", async (c) => {
    const sent = await readFiles(c);
    if (!sent) return fail(c, 400, "要求の形が正しくありません");
    return c.json(await importFiles(sent.database, sent.name, sent.files));
  });

  // 比べる相手のファイル。別のモデルでもよい
  app.post("/api/compare/files", async (c) => {
    const sent = await readFiles(c);
    if (!sent) return fail(c, 400, "要求の形が正しくありません");
    return c.json(await readOther(sent.database, sent.name, sent.files));
  });

  // 確認済みの記録。場所は開いているモデルの隣に決まっていて、画面からは選べない
  const reviews = new ModelStore(reviewedPathOf(store.path));
  /** 読めない記録を「ない」ことにすると、書き足したときに消してしまう */
  const readReviews = async (): Promise<{ value: Reviewed; revision: string | null }> => {
    const found = await reviews.read();
    if (!found) return { value: NOTHING_REVIEWED, revision: null };
    const value = parseReviewed(found.text);
    if (!value) throw new ModelFileError(`確認済みの記録を読めません: ${reviews.fileName}`);
    return { value, revision: found.revision };
  };
  const sendReviews = (c: Context, value: Reviewed, revision: string | null) =>
    c.json({ fileName: reviews.fileName, revision, reviewed: value.reviewed });

  app.get("/api/reviewed", async (c) => {
    const { value, revision } = await readReviews();
    return sendReviews(c, value, revision);
  });

  // 見ないまま全部を確認済みにできないよう、1 件ずつ受け取る
  app.put("/api/reviewed", async (c) => {
    const body = ReviewRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, "要求の形が正しくありません");
    const { baseRevision, id, fingerprint } = body;
    const { value, revision } = await readReviews();
    if (revision !== baseRevision) throw new ConflictError("確認済みの記録が、ほかで変更されています");
    const next =
      fingerprint === null ? withoutReviewed(value, id) : withReviewed(value, [{ id, fingerprint }]);
    if (fingerprint === null && next.reviewed.length === value.reviewed.length)
      return sendReviews(c, value, revision);
    return sendReviews(c, next, await reviews.write(serializeReviewed(next), revision));
  });

  app.all("/api/*", (c) => c.json({ error: "その機能はありません" }, 404));
  if (webRoot !== undefined) app.use("*", serveStatic({ root: webRoot }));
  return app;
}

/** フォームで送られた、DB の種類、モデルの名前、ファイル */
async function readFiles(c: Context) {
  const form = await c.req.formData().catch(() => undefined);
  const database = z.enum(DATABASES).safeParse(form?.get("database"));
  const name = form?.get("name");
  const files = form?.getAll("file").filter((f) => f instanceof File) ?? [];
  if (!database.success || typeof name !== "string" || files.length === 0) return undefined;
  return { database: database.data, name, files };
}

async function readJson(c: Context): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = await c.req.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
