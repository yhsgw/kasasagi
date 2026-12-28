// ローカルサーバー。画面の配信と、モデルファイルの読み書きだけを受け持つ。
import { dirname } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as z from "zod";
import { ModelFileError, parseModel, serializeModel, validateModel } from "../core/file.ts";
import { DATABASES, emptyModel } from "../core/model.ts";
import type { Text } from "../i18n/message.ts";
import { ImportError, withoutConnection } from "./import/connection.ts";
import { importFiles, importModel } from "./import/index.ts";
import { readOther } from "./import/other.ts";
import { NameError, SUFFIX } from "./new-name.ts";
import { type OpenedModel, PlaceError, type Places } from "./places.ts";
import {
  NOTHING_REVIEWED,
  parseReviewed,
  type Reviewed,
  ReviewRequest,
  serializeReviewed,
  withoutReviewed,
  withReviewed,
} from "./reviewed.ts";
import { ConflictError } from "./store.ts";
import { same, type Ticket } from "./ticket.ts";

export interface AppOptions {
  /** 開いてよい範囲と、開いたモデル */
  places: Places;
  /** 起動ごとに作る合言葉。URL の # 以降で画面に渡す */
  token: string;
  /** token に替えられる、一度だけ使える合言葉。ブラウザを自動で開くときだけある */
  ticket?: Ticket | undefined;
  /** ブラウザから見たポート番号 */
  publicPort: number;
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

const BrowseRequest = z.strictObject({ place: z.string() });
const OpenRequest = z.strictObject({ place: z.string(), missing: z.boolean().default(false) });
const CreateRequest = z.strictObject({ folder: z.string(), name: z.string() });
const EnterRequest = z.strictObject({ code: z.string() });

const MAX_BODY = 64 * 1024 * 1024;
/** DB のファイルを、そのまま受け取れる大きさ */
const MAX_FILES = 256 * 1024 * 1024;
/** DB から書き出したファイルを受け取るところ */
const FILE_PATHS = ["/api/import/files", "/api/compare/files"];

/** ファイルを扱えなかった理由のうち、利用者が直せるもの */
const REASONS: Record<string, string> = {
  EACCES: "ファイルかフォルダを使う権限がありません",
  EPERM: "ファイルかフォルダを使う権限がありません",
  EROFS: "読み取り専用のディスクなので、書き込めません",
  ENOSPC: "ディスクの空きが足りません",
  EDQUOT: "使えるディスクの量を超えています",
  ENAMETOOLONG: "名前が長すぎます",
};

const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const fail = (c: Context, status: 400 | 403 | 404 | 409 | 413 | 422 | 500 | 502, error: Text, more = {}) =>
  c.json({ error, ...more }, status);

const limitTo = (maxSize: number, message: string) =>
  bodyLimit({ maxSize, onError: (c) => fail(c, 413, message) });

export function createApp(options: AppOptions): Hono {
  const { places, token, publicPort, webRoot } = options;
  const hosts = new Set([`127.0.0.1:${publicPort}`, `localhost:${publicPort}`, `[::1]:${publicPort}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof ConflictError) return fail(c, 409, error.message);
    if (error instanceof ModelFileError) return fail(c, 422, error.text, { issues: error.issues });
    if (error instanceof PlaceError) return fail(c, 422, error.message, { code: "place" });
    if (error instanceof NameError) return fail(c, 422, error.message, { code: "name" });
    if (error instanceof ImportError) return fail(c, 502, error.message);
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code === undefined ? undefined : REASONS[code];
    if (reason !== undefined) return fail(c, 422, `${reason}(${code})`);
    // 詳しい内容は返さず、種類だけを記録する(要求の中身を記録に残さないため)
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
        "ブラウザを自動で開いたときの URL は、1 回だけ、起動してから 60 秒の間だけ使えます。kasasagi を起動した端末に出ている、#token= の付いた URL を開いてください",
        { code: "token" },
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
        "kasasagi を起動した端末に出ている、#token= の付いた URL を開いてください。起動し直すと、前の URL は使えなくなります",
        { code: "token" },
      );
    }
    await next();
    c.header("Cache-Control", "no-store");
  });

  const files = limitTo(MAX_FILES, "ファイルが大きすぎます。定義だけを書き出したファイルを使ってください");
  const others = limitTo(MAX_BODY, "データが大きすぎます");
  app.use("/api/*", (c, next) => (FILE_PATHS.includes(c.req.path) ? files : others)(c, next));

  // 起動のときに渡したもの。1 つのモデルに決まれば、open にその番号を入れる。folder は、初めに中を見せるフォルダ
  app.get("/api/start", async (c) => {
    const folder = places.base === undefined ? null : places.placeOf(places.base);
    const answer = { container: places.isContainer, folder };
    const [only, ...rest] = places.given;
    if (rest.length > 0) {
      const given = await Promise.all(
        places.given.map(async (g) => ({
          kind: g.kind,
          place: places.placeOf(g.path),
          label: places.labelOf(g.path),
          ...(g.kind === "file" ? { id: g.id, isNew: !(await places.exists(g.path)) } : {}),
        })),
      );
      return c.json({ ...answer, given });
    }
    if (only?.kind === "file") return c.json({ ...answer, given: [], open: only.id });
    // 読めないフォルダの理由は、一覧を出すときに伝える
    const listed = folder === null ? undefined : await places.list(folder).catch(() => undefined);
    const ids = new Set(listed?.models.map((m) => m.id));
    return c.json({ ...answer, given: [], ...(ids.size === 1 ? { open: [...ids][0] } : {}) });
  });

  app.post("/api/browse", async (c) => {
    const body = BrowseRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, "要求の形が正しくありません");
    return c.json(await places.list(body.place));
  });

  // 起動し直したあとに残っていたタブが、覚えている場所から番号をもらう
  app.post("/api/open", async (c) => {
    const body = OpenRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, "要求の形が正しくありません");
    return c.json({ id: (await places.open(body.place, body.missing)).id });
  });

  // 新しいモデルの番号を決める。ファイルは、最初の保存で作る。「別名で保存」も、これに続けて保存する
  app.post("/api/create", async (c) => {
    const body = CreateRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, "要求の形が正しくありません");
    const { id, store } = await places.create(body.folder, body.name);
    return c.json({ id, fileName: store.fileName });
  });

  app.get("/api/recent", async (c) => c.json(await places.listRecent()));
  app.delete("/api/recent", async (c) => {
    await places.clearRecent();
    return c.json(await places.listRecent());
  });

  /** 番号の示すモデルに対する処理。場所は、開くときに確かめたものから変わらない */
  const forModel =
    (work: (c: Context, opened: OpenedModel) => Promise<Response>) =>
    async (c: Context): Promise<Response> => {
      const opened = await places.find(c.req.param("id") ?? "");
      if (opened) return work(c, opened);
      return fail(c, 404, "このモデルは、今の kasasagi ではまだ開かれていません", { code: "unknown" });
    };

  app.get(
    "/api/models/:id/model",
    forModel(async (c, opened) => {
      const { store } = opened;
      const file = await store.read();
      if (file) opened.existed = true;
      const name = store.fileName.slice(0, -SUFFIX.length) || "model";
      const folder = dirname(opened.path);
      const model = file ? parseModel(file.text) : emptyModel(name, opened.database);
      if (file) places.used(opened);
      return c.json({
        id: opened.id,
        place: places.placeOf(opened.path),
        folder: places.labelOf(folder),
        fileName: store.fileName,
        revision: file?.revision ?? null,
        model,
        undecided: !file && opened.database === undefined,
        gone: !file && opened.existed,
      });
    }),
  );

  app.put(
    "/api/models/:id/model",
    forModel(async (c, opened) => {
      const body = await readJson(c);
      const base = body?.baseRevision;
      if (base !== null && typeof base !== "string") return fail(c, 400, "要求の形が正しくありません");
      const text = serializeModel(validateModel(body?.model));
      const revision = await opened.store.write(text, base);
      opened.existed = true;
      places.used(opened);
      return c.json({ revision });
    }),
  );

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
  /** 読めない記録を「ない」ことにすると、書き足したときに消してしまう */
  const readReviews = async (opened: OpenedModel) => {
    const store = await opened.reviews();
    const found = await store.read();
    const value = found ? parseReviewed(found.text) : NOTHING_REVIEWED;
    if (!value) throw new ModelFileError(`確認済みの記録を読めません: ${store.fileName}`);
    return { store, value, revision: found?.revision ?? null };
  };
  const sendReviews = (c: Context, fileName: string, value: Reviewed, revision: string | null) =>
    c.json({ fileName, revision, reviewed: value.reviewed });

  app.get(
    "/api/models/:id/reviewed",
    forModel(async (c, opened) => {
      const { store, value, revision } = await readReviews(opened);
      return sendReviews(c, store.fileName, value, revision);
    }),
  );

  // 見ないまま全部を確認済みにできないよう、1 件ずつ受け取る
  app.put(
    "/api/models/:id/reviewed",
    forModel(async (c, opened) => {
      const body = ReviewRequest.safeParse(await readJson(c)).data;
      if (!body) return fail(c, 400, "要求の形が正しくありません");
      const { baseRevision, id, fingerprint } = body;
      const { store, value, revision } = await readReviews(opened);
      if (revision !== baseRevision) throw new ConflictError("確認済みの記録が、ほかで変更されています");
      const next =
        fingerprint === null ? withoutReviewed(value, id) : withReviewed(value, [{ id, fingerprint }]);
      if (fingerprint === null && next.reviewed.length === value.reviewed.length)
        return sendReviews(c, store.fileName, value, revision);
      return sendReviews(c, store.fileName, next, await store.write(serializeReviewed(next), revision));
    }),
  );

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
