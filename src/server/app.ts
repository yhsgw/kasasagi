// ローカルサーバー。画面の配信と、モデルファイルの読み書きだけを受け持つ。
import { dirname } from "node:path";
import { setImmediate as pause } from "node:timers/promises";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as z from "zod";
import { ModelFileError, readModelFile, serializeModel, validateModel } from "../core/file.ts";
import { DATABASES, emptyModel } from "../core/model.ts";
import { type Message, message, type Text } from "../i18n/message.ts";
import { hideConnection, ImportError } from "./import/connection.ts";
import { importFiles, importModel } from "./import/index.ts";
import { readOther } from "./import/other.ts";
import { NameError, SUFFIX } from "./new-name.ts";
import {
  changeRecord,
  RecordError,
  type RecordFile,
  RecordRequest,
  readRecord,
  SaveChange,
  saveWith,
} from "./not-imported.ts";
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
import { ConflictError, fileProblem } from "./store.ts";
import { same, type Ticket } from "./ticket.ts";
import { BaseNeeded, EDIT, type Unsaved, UnsavedError, UnsavedMoved } from "./unsaved.ts";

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
  /** 保存していない編集の控え。残さないように言われたときはない */
  unsaved?: Unsaved | undefined;
  /** 思わぬ失敗の記録。端末に出す言語は、起動した側が決める */
  log: (text: Text) => void;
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

const Edit = z.string().regex(EDIT);
const Revision = z.string().nullable();
const Count = z.int().nonnegative();
const KeepRequest = z.strictObject({
  count: Count,
  model: z.unknown(),
  /** もとの内容と、その版。前に送ったものと同じなら、どちらも省く */
  base: z.unknown().optional(),
  baseRevision: Revision.optional(),
  notImported: SaveChange.optional(),
});
const TakeRequest = z.strictObject({ as: Edit, version: z.string() });
/** version は、利用者が見て捨てるとき。count は、画面が自分の控えを片付けるとき */
const DropRequest = z.union([z.strictObject({ version: z.string() }), z.strictObject({ count: Count })]);

const MAX_BODY = 64 * 1024 * 1024;
/** DB のファイルを、そのまま受け取れる大きさ */
const MAX_FILES = 256 * 1024 * 1024;
/** DB から書き出したファイルを受け取るところ */
const FILE_PATHS = ["/api/import/files", "/api/compare/files"];

/** これより前に届いたものは、ほかのブラウザで編集しているところではないとみなす(ミリ秒) */
const RECENTLY = 60_000;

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

const limitTo = (maxSize: number, text: Message) =>
  bodyLimit({ maxSize, onError: (c) => fail(c, 413, text) });

export function createApp(options: AppOptions): Hono {
  const { places, token, publicPort, webRoot, log } = options;
  const hosts = new Set([`127.0.0.1:${publicPort}`, `localhost:${publicPort}`, `[::1]:${publicPort}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof ConflictError) return fail(c, 409, error.text);
    if (error instanceof ModelFileError)
      return fail(c, 422, error.text, {
        issues: error.issues.map(({ path, message }) => ({ path, message })),
      });
    if (error instanceof PlaceError) return fail(c, 422, error.text, { code: "place" });
    if (error instanceof NameError) return fail(c, 422, error.text, { code: "name" });
    if (error instanceof RecordError) return fail(c, 422, error.text, { code: "record" });
    if (error instanceof ImportError) return fail(c, 502, error.text);
    if (error instanceof UnsavedError) return fail(c, 422, error.text, { code: "unsaved" });
    if (error instanceof BaseNeeded) return fail(c, 409, message("server.badRequest"), { code: "base" });
    if (error instanceof UnsavedMoved) return fail(c, 409, message("server.unsavedMoved"), { code: "moved" });
    const problem = fileProblem(error);
    if (problem) return fail(c, 422, problem);
    const { code } = error as NodeJS.ErrnoException;
    // 詳しい内容は返さず、種類だけを記録する(要求の中身を記録に残さないため)
    const { name } = error;
    log(code ? message("start.loggedCode", { name, code }) : message("start.logged", { name }));
    return fail(c, 500, code ? message("server.failedCode", { code }) : message("server.failed"));
  });

  app.use(async (c, next) => {
    // Host の確認は、悪意のあるサイトが、そのドメインを 127.0.0.1 に向ける攻撃への対策
    if (!hosts.has(c.req.header("host") ?? "")) return fail(c, 403, message("server.badHost"));
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
  });

  // token なしで呼べるのは、ここだけ。断る理由は、使用済み、時間切れ、まちがいのどれでも同じ文にする
  app.post("/api/enter", limitTo(1024, message("server.tooLarge")), async (c) => {
    c.header("Cache-Control", "no-store");
    if (!origins.has(c.req.header("origin") ?? "")) return fail(c, 403, message("server.otherSite"));
    const body = EnterRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, message("server.badRequest"));
    if (!options.ticket?.take(body.code)) {
      return fail(c, 403, message("server.usedTicket"), { code: "token" });
    }
    return c.json({ token });
  });

  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("origin");
    const changes = c.req.method !== "GET" && c.req.method !== "HEAD";
    if (origin === undefined ? changes : !origins.has(origin)) {
      return fail(c, 403, message("server.otherSite"));
    }
    if (!same(c.req.header("x-kasasagi-token") ?? "", token)) {
      return fail(c, 403, message("server.badToken"), { code: "token" });
    }
    await next();
    c.header("Cache-Control", "no-store");
  });

  const files = limitTo(MAX_FILES, message("server.fileTooLarge"));
  const others = limitTo(MAX_BODY, message("server.tooLarge"));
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
    if (!body) return fail(c, 400, message("server.badRequest"));
    return c.json(await places.list(body.place));
  });

  // 起動し直したあとに残っていたタブが、覚えている場所から番号をもらう
  app.post("/api/open", async (c) => {
    const body = OpenRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, message("server.badRequest"));
    return c.json({ id: (await places.open(body.place, body.missing)).id });
  });

  // 新しいモデルの番号を決める。ファイルは、最初の保存で作る。「別名で保存」も、これに続けて保存する
  app.post("/api/create", async (c) => {
    const body = CreateRequest.safeParse(await readJson(c)).data;
    if (!body) return fail(c, 400, message("server.badRequest"));
    const { id, store } = await places.create(body.folder, body.name);
    return c.json({ id, fileName: store.fileName });
  });

  app.get("/api/unsaved", async (c) => {
    type Left = NonNullable<Awaited<ReturnType<Places["leftBehind"]>>>;
    const found: (Left & { edit: string; editedAt: string; recent: boolean })[] = [];
    const links: { from: string; id: string; edit: string }[] = [];
    for (const { id, place, isNew, edit, editedAt, time } of (await options.unsaved?.all()) ?? []) {
      const model = await places.leftBehind(place, isNew);
      if (!model) continue;
      links.push({ from: id, id: model.id, edit });
      // 場所が替わる前と後の、同じ画面の控え。新しい順なので、先に出したほうだけにする
      if (found.some((f) => f.id === model.id && f.edit === edit)) continue;
      found.push({ ...model, edit, editedAt, recent: Date.now() - time < RECENTLY });
    }
    options.unsaved?.link(links);
    return c.json({ edits: found });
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
      return fail(c, 404, message("server.notOpened"), { code: "unknown" });
    };

  app.get(
    "/api/models/:id/model",
    forModel(async (c, opened) => {
      const { store } = opened;
      const file = await store.readContent().catch(async (e) => {
        // フォルダごと移されたあとでも、残っている編集は戻せるようにする
        if (await places.isFolderGone(opened)) return undefined;
        throw e;
      });
      if (file) opened.existed = true;
      const name = store.fileName.slice(0, -SUFFIX.length) || "model";
      const folder = dirname(opened.path);
      const model = file ? readModelFile(file.content).model : emptyModel(name, opened.database);
      if (file) {
        opened.readable = file.revision;
        places.used(opened);
      }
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

  // 開いている画面が、ほかで変わっていないかを繰り返したずねる。中身は返さない
  app.get(
    "/api/models/:id/revision",
    forModel(async (c, opened) => {
      const revision = await opened.store.revision();
      if (revision !== null) opened.existed = true;
      return c.json({ revision });
    }),
  );

  app.put(
    "/api/models/:id/model",
    forModel(async (c, opened) => {
      const body = await readJson(c);
      const base = body?.baseRevision;
      if (base !== null && typeof base !== "string") return fail(c, 400, message("server.badRequest"));
      const change = SaveChange.optional().safeParse(body?.notImported);
      if (!change.success) return fail(c, 400, message("server.badRequest"));
      const model = validateModel(body?.model);
      const text = serializeModel(model);
      // 起動し直す前から開いているタブは、今は読めないファイルの版を持っていることがある。読めないものは上書きしない
      if (base !== null && base !== opened.readable) {
        const now = await opened.store.readContent();
        if (now?.revision === base) readModelFile(now.content);
      }
      const { revision, unread } = change.data
        ? await saveWith(opened.store, opened.notImported, change.data, text, base, log)
        : { revision: await opened.store.write(text, base), unread: false };
      opened.existed = true;
      opened.readable = revision;
      places.used(opened);
      // 書き終えてから消す。消し終わるのは待たない
      const [edit, count] = [Edit.safeParse(body?.edit).data, Count.safeParse(body?.count).data];
      if (edit !== undefined && count !== undefined)
        options.unsaved?.settle(opened.id, edit, count, model).catch(() => undefined);
      // 取り込めなかった定義の記録を読めないので、変えられなかった
      return c.json({ revision, ...(unread ? { recordUnread: true } : {}) });
    }),
  );

  // 保存していない編集の控え。enabled が false なら、画面は送らない
  app.get(
    "/api/models/:id/unsaved",
    forModel(async (c, { id }) => {
      const { unsaved } = options;
      const now = Date.now();
      const edits = (await unsaved?.list(id)) ?? [];
      return c.json({
        enabled: unsaved !== undefined,
        edits: edits.map(({ edit, time }) => ({ edit, recent: now - time < RECENTLY })),
      });
    }),
  );

  /** 控えに対する処理。編集の番号は、画面が決める */
  const forUnsaved = (
    work: (c: Context, unsaved: Unsaved, opened: OpenedModel, edit: string) => Promise<Response>,
  ) =>
    forModel(async (c, opened) => {
      const edit = Edit.safeParse(c.req.param("edit")).data;
      if (!options.unsaved || edit === undefined) return fail(c, 400, message("server.badRequest"));
      return work(c, options.unsaved, opened, edit);
    });

  app.get(
    "/api/models/:id/unsaved/:edit",
    forUnsaved(async (c, unsaved, { id }, edit) => {
      const kept = await unsaved.read(id, edit);
      if (!kept) throw new UnsavedMoved();
      return c.json(kept);
    }),
  );

  app.put(
    "/api/models/:id/unsaved/:edit",
    forUnsaved(async (c, unsaved, opened, edit) => {
      const body = KeepRequest.safeParse(await readJson(c)).data;
      if (!body) return fail(c, 400, message("server.badRequest"));
      // 大きなモデルでは、確かめるのに時間がかかる。区切りごとに、待っている保存などに譲る
      const model = validateModel(body.model);
      await pause();
      const { baseRevision: revision } = body;
      const base = revision === undefined ? undefined : { revision, model: validateModel(body.base) };
      if (base) await pause();
      await unsaved.put(
        opened.id,
        edit,
        places.placeOf(opened.path),
        model,
        body.count,
        base,
        body.notImported,
      );
      return c.json({});
    }),
  );

  app.post(
    "/api/models/:id/unsaved/:edit/take",
    forUnsaved(async (c, unsaved, { id }, edit) => {
      const body = TakeRequest.safeParse(await readJson(c)).data;
      if (!body) return fail(c, 400, message("server.badRequest"));
      await unsaved.take(id, edit, body.as, body.version);
      return c.json({});
    }),
  );

  app.delete(
    "/api/models/:id/unsaved/:edit",
    forUnsaved(async (c, unsaved, { id }, edit) => {
      const body = DropRequest.safeParse(await readJson(c)).data;
      if (!body) return fail(c, 400, message("server.badRequest"));
      if ("version" in body) await unsaved.remove(id, edit, body.version);
      else await unsaved.settle(id, edit, body.count);
      return c.json({});
    }),
  );

  app.post("/api/import", async (c) => {
    const body = ImportRequest.safeParse(await readJson(c));
    if (!body.success) return fail(c, 400, message("server.badRequest"));
    // 接続情報は、この処理の中だけで使う。保存も記録もせず、失敗の理由にも入れない
    try {
      return c.json(await importModel(body.data));
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      throw new ImportError(hideConnection(e.text, body.data.connection));
    }
  });

  // 利用者が DB から書き出したファイル。読み終えたら捨てる
  app.post("/api/import/files", async (c) => {
    const sent = await readFiles(c);
    if (!sent) return fail(c, 400, message("server.badRequest"));
    return c.json(await importFiles(sent.database, sent.name, sent.files));
  });

  // 比べる相手のファイル。別のモデルでもよい
  app.post("/api/compare/files", async (c) => {
    const sent = await readFiles(c);
    if (!sent) return fail(c, 400, message("server.badRequest"));
    return c.json(await readOther(sent.database, sent.name, sent.files));
  });

  // 確認済みの記録。場所は開いているモデルの隣に決まっていて、画面からは選べない
  /** 読めない記録を「ない」ことにすると、書き足したときに消してしまう */
  const readReviews = async (opened: OpenedModel) => {
    const store = await opened.reviews();
    const found = await store.read();
    const value = found ? parseReviewed(found.text) : NOTHING_REVIEWED;
    if (!value) throw new ModelFileError(message("server.badReviews", { file: store.fileName }));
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
      if (!body) return fail(c, 400, message("server.badRequest"));
      const { baseRevision, id, fingerprint } = body;
      const { store, value, revision } = await readReviews(opened);
      if (revision !== baseRevision) throw new ConflictError(message("server.reviewsChanged"));
      const next =
        fingerprint === null ? withoutReviewed(value, id) : withReviewed(value, [{ id, fingerprint }]);
      if (fingerprint === null && next.reviewed.length === value.reviewed.length)
        return sendReviews(c, store.fileName, value, revision);
      return sendReviews(c, store.fileName, next, await store.write(serializeReviewed(next), revision));
    }),
  );

  // 取り込めなかった定義の記録。場所は、確認済みの記録と同じく、開いているモデルの隣に決まっている
  const sendRecord = async (c: Context, opened: OpenedModel, { revision, found }: RecordFile) =>
    c.json({ fileName: (await opened.notImported()).fileName, revision, found: found ?? null });
  app.get(
    "/api/models/:id/not-imported",
    forModel(async (c, opened) => sendRecord(c, opened, await readRecord(await opened.notImported()))),
  );
  app.put(
    "/api/models/:id/not-imported",
    forModel(async (c, opened) => {
      const body = RecordRequest.safeParse(await readJson(c)).data;
      if (!body) return fail(c, 400, message("server.badRequest"));
      return sendRecord(c, opened, await changeRecord(await opened.notImported(), opened.store, body));
    }),
  );

  app.all("/api/*", (c) => fail(c, 404, message("server.unknownPath")));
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
