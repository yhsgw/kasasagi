// テストごとに、一時フォルダのファイルで本物のサーバーを起動する。
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test as base, expect, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { recentIn, SERVER } from "../program.ts";

export { expect };

export const exampleText = await readFile("examples/shop.kasasagi.json", "utf8");

export class Workspace {
  readonly path: string;
  readonly page: Page;
  private readonly port: number;
  private server: ChildProcess | undefined;
  /** 起動のときに渡すもの */
  targets: string[];
  /** サーバーの出力。秘密の値が漏れていないかの確認にも使う */
  output = "";
  /** テストがサーバーを止めたことがあるか */
  stopped = false;
  /** 答えを待っている要求。繰り返し版をたずねるものは除く */
  private readonly running = new Set<Request>();
  /** holdLater で止めていて、まだ放していない要求 */
  readonly held = new Set<Request>();

  constructor(page: Page, path: string, port: number) {
    this.page = page;
    page.on("request", (r) => {
      if (/\/api\//.test(r.url()) && !API.revision.test(r.url())) this.running.add(r);
    });
    for (const end of ["requestfinished", "requestfailed"] as const)
      page.on(end as "requestfinished", (r) => this.running.delete(r));
    this.path = path;
    this.port = port;
    this.targets = [path];
  }

  read = () => readFile(this.path, "utf8");

  /** args を省くと、新しいファイルは PostgreSQL のモデルになる */
  async open(
    content?: string,
    env: Record<string, string> = {},
    args = ["--database", "postgresql"],
  ): Promise<void> {
    if (content !== undefined) await writeFile(this.path, content);
    await this.page.goto(await this.start(env, args));
  }

  /** 同じポートで起動し直し、新しい URL を返す。画面はそのまま */
  async restart(env: Record<string, string> = {}, args: string[] = []): Promise<string> {
    await this.closed();
    this.output = "";
    return this.start(env, args);
  }

  start(env: Record<string, string>, args: string[]): Promise<string> {
    const [command, ...first] = SERVER;
    const server = spawn(command, [...first, ...this.targets, "--port", String(this.port), ...args], {
      // 最近使ったファイルの記録を、ほかのテストと分ける
      env: { ...process.env, ...recentIn(join(dirname(this.path), "../state")).env, ...env },
    });
    this.server = server;
    return new Promise<string>((resolve, reject) => {
      const onData = (chunk: Buffer) => {
        this.output += chunk.toString();
        const found = this.output.match(/http:\S+/);
        if (found) resolve(found[0]);
      };
      server.stdout.on("data", onData);
      server.stderr.on("data", onData);
      server.on("exit", () => reject(new Error(`サーバーが終了した: ${this.output}`)));
    });
  }

  close(): void {
    this.stopped = true;
    this.server?.kill("SIGTERM");
  }

  /** 止めて、終わるまで待つ。サーバーは、止める合図のあとも、最近使ったファイルの記録などを書き終えることがある */
  async closed(): Promise<void> {
    const { server } = this;
    this.close();
    if (server && server.exitCode === null && server.signalCode === null) await once(server, "exit");
  }

  /**
   * ここまでの操作で始まった要求がすべて終わり、画面がその答えを描き終えるまで待つ。
   * 「何も変わらない」ことを、時間で待たずに確かめるときに使う。holdLater で止めている要求は待たない
   */
  async settled(): Promise<void> {
    const waiting = () => [...this.running].filter((r) => !this.held.has(r));
    do {
      await Promise.all(waiting().map(async (r) => (await r.response())?.finished()));
      // あとから出した要求の答えは、先に届いた答えのあとで処理される。いちばん優先度の低い仕事の番が来るのは、描き終えたあと
      await this.page.evaluate(async () => {
        await (await fetch("/", { cache: "no-store" })).text();
        // requestIdleCallback は、描き直すものがない間、いつまでも呼ばれないことがある
        await scheduler.postTask(() => {}, { priority: "background" });
      });
    } while (waiting().length > 0);
  }

  table = (name: string): Locator => this.page.locator(`.react-flow__node[data-id="${name}"]`);

  async save(): Promise<void> {
    await this.page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(this.page.getByTestId("status")).toHaveText("保存済み");
  }

  /** テーブルの見出しをつかんで動かす */
  async drag(name: string, dx: number, dy: number): Promise<void> {
    const box = await this.table(name).boundingBox();
    if (!box) throw new Error(`${name} が見えない`);
    const { mouse } = this.page;
    await mouse.move(box.x + 30, box.y + 12);
    await mouse.down();
    await mouse.move(box.x + 30 + dx / 2, box.y + 12 + dy / 2, { steps: 4 });
    await mouse.move(box.x + 30 + dx, box.y + 12 + dy, { steps: 4 });
    await mouse.up();
  }
}

/**
 * 画面からの要求を、途中から横取りする。ページを開く前に呼び、横取りしたい所で start を呼ぶ。
 * 開いたページで page.route を呼ぶと、戻ってから少しの間、要求がそのままサーバーに届くことがある
 * (画面が版をたずねるなど、ほかの要求と重なったとき)。開く前に仕掛けておけば、起きない。
 */
export async function interceptLater(page: Page, method: string, url: RegExp) {
  let handle: ((route: Route) => Promise<void>) | undefined;
  let state = "要求がない";
  const sent = new Set<Request>();
  const isTarget = (r: Request) => r.method() === method && url.test(r.url());
  await page.route(url, async (route) => {
    if (!handle || !isTarget(route.request())) return route.fallback();
    state = "受け止めた";
    await handle(route);
  });
  page.on("request", (r) => {
    if (handle && isTarget(r)) sent.add(r);
  });
  page.on("response", (r) => {
    if (sent.has(r.request()) && state === "要求がない") state = "横取りできず、サーバーの答えが届いた";
  });
  return {
    start(next: (route: Route) => Promise<void>): void {
      state = "要求がない";
      sent.clear();
      handle = next;
    },
    stop(): void {
      handle = undefined;
    },
    /** 仕掛けが効いたことを確かめる */
    caught: (options: { timeout?: number } = {}) =>
      expect.poll(() => state, { message: `${method} ${url} の横取り`, ...options }).toBe("受け止めた"),
  };
}

/** 画面がサーバーに頼む仕事の場所 */
export const API = {
  model: /\/api\/models\/[^/]+\/model$/,
  revision: /\/api\/models\/[^/]+\/revision$/,
  create: /\/api\/create$/,
  import: /\/api\/import(\/files)?$/,
};

/**
 * 画面からの要求を 1 回だけ止め、間に別の操作やファイルの変更をはさんでから放す。
 * ページを開く前に呼び、止めたい所で start を呼ぶ。続けて何度でも使える
 */
export async function holdLater(workspace: Workspace, method: string, url: RegExp) {
  const { start, stop, caught } = await interceptLater(workspace.page, method, url);
  const { held } = workspace;
  let free = () => {};
  let reached = Promise.resolve();
  return {
    /**
     * 次の 1 回を止める。request は、サーバーに届く前で止める。answer は、サーバーが処理を終え、
     * 答えが画面に届く前で止める。reply を渡すと、サーバーには頼まず、放したときにそれを答える。
     * ファイルを送る要求は、request で止める。answer では Playwright が送り直し、ファイルの中身が抜ける
     */
    start(at: "request" | "answer", reply?: object): void {
      const { promise: freed, resolve } = Promise.withResolvers<void>();
      let isFree = false;
      let request: Request | undefined;
      free = () => {
        isFree = true;
        if (request) held.delete(request);
        resolve();
      };
      const place = Promise.withResolvers<void>();
      reached = place.promise;
      // 待つ前に失敗しても、caught で受け取る
      reached.catch(() => undefined);
      start(async (route) => {
        stop();
        request = route.request();
        if (!isFree) held.add(request);
        if (reply || at === "request") place.resolve();
        if (reply) {
          await freed;
          return route.fulfill({ json: reply });
        }
        if (at === "request") {
          await freed;
          return route.continue();
        }
        const response = await route.fetch().catch((e) => {
          place.reject(e);
          throw e;
        });
        place.resolve();
        await freed;
        await route.fulfill({ response });
      });
    },
    /** 決めた所で止まるまで待つ。answer なら、サーバーが処理を終えるまで */
    async caught(options?: { timeout?: number }): Promise<void> {
      await caught(options);
      await reached;
    },
    /** 放し、画面が答えを受け取って、描き終えるまで待つ */
    async release(): Promise<void> {
      free();
      await workspace.settled();
    },
  };
}

/** 画面が落ち終わるのを待つ、いちばん長い時間(ミリ秒)。遅い機械では、プロセスが消えるまでに 5 秒を超えることがある */
const CRASHING = 20_000;
/** 画面を動かしているプロセスを落とし、消えるまで待つ。beforeunload も、閉じるときの処理も動かない */
export async function crash(page: Page): Promise<void> {
  // 落ちるのを待つ分だけ、テストの時間を延ばす。ほかの操作に使える時間は変えない
  const info = test.info();
  info.setTimeout(info.timeout + CRASHING);
  const session = await page.context().newCDPSession(page);
  const crashed = page.waitForEvent("crash", { timeout: CRASHING });
  let answer = "返っていない(落とす命令は、断られていない)";
  // 落ちると、答えは返らない
  session.send("Page.crash").then(
    () => {
      answer = "落ちずに、命令だけが終わった";
    },
    (e) => {
      answer = `断られた: ${e.message}`;
    },
  );
  await crashed.catch((cause) => {
    throw new Error(`画面が落ちない。落とす命令の答え: ${answer}`, { cause });
  });
}

/** エラーの出た要求の場所。# や ? のあとには token や合言葉が入ることがあるので、パスだけにする */
function placeOf(url: string): string {
  return URL.canParse(url) ? ` (${new URL(url).pathname})` : "";
}

export const test = base.extend<{ workspace: Workspace }>({
  workspace: async ({ page }, use, info) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => {
      if (m.type() !== "error" || /status of (4|502)|ERR_CONNECTION_REFUSED/.test(m.text())) return;
      // 画面は 1 秒ごとに版をたずねるので、テストがサーバーを止めた瞬間に、その要求が途中で切れることがある。
      // エラーの名前は、切れた時機で変わる
      if (workspace.stopped && m.location().url.endsWith("/revision") && m.text().includes("net::ERR_"))
        return;
      problems.push(`${m.text()}${placeOf(m.location().url)}`);
    });
    // 自分のサーバー以外への通信があれば、失敗にする
    page.on("request", (r) => {
      if (!/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(r.url())) problems.push(`外部への通信: ${r.url()}`);
    });
    const dir = await mkdtemp(join(tmpdir(), "kasasagi-e2e-"));
    // 画面にはフォルダの名前の末尾 2 段が出る。毎回変わる名前が、表示の幅や、文字での検索に影響しないようにする
    const folder = join(dir, "work", "db");
    await mkdir(folder, { recursive: true });
    const workspace = new Workspace(page, join(folder, "shop.kasasagi.json"), 6200 + info.parallelIndex);
    await use(workspace);
    // 答えを待っている要求を、サーバーを止めて切ると、エラーに数えてしまう。先に画面を閉じて、やめさせる。
    // エラーが出ていれば、画面の画像を残せるように、開いたままにする。出たばかりのものが届くのを、先に待つ。
    // setTimeout は、画面の時計を止めたテストでは終わらないので、使わない
    await page.evaluate(() => scheduler.postTask(() => {}, { delay: 1 })).catch(() => {});
    if (problems.length === 0) await page.close();
    // 待たずに消すと、消している間に書かれて、消せないことがある
    await workspace.closed();
    await rm(dir, { recursive: true });
    expect(problems, "画面のエラーと外部への通信").toEqual([]);
  },
});
