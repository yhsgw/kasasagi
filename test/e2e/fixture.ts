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

  constructor(page: Page, path: string, port: number) {
    this.page = page;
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

/** モデルの読み書きの答えを 1 回だけ止める。ページを開く前に呼び、止めたい所で start を呼ぶ */
export async function holdModelAnswer(page: Page, method: "GET" | "PUT") {
  const { start, stop, caught } = await interceptLater(page, method, /\/api\/models\/[^/]+\/model$/);
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => {
    answer = resolve;
  });
  return {
    start: () =>
      start(async (route) => {
        stop();
        // サーバーは処理を終えたが、答えがまだ画面に届いていない
        const response = await route.fetch();
        await waiting;
        await route.fulfill({ response });
      }),
    caught,
    answer: () => answer(),
  };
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
