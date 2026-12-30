// 同じ kasasagi のほかのタブとのやり取り。token を分けてもらうことと、同じモデルを開いているかを知ること。
// 届くのは、同じブラウザで、URL の番号とポートが同じタブだけ。
import { useEffect, useMemo, useSyncExternalStore } from "react";

type Message =
  /** to があれば、そのタブだけにたずねる */
  | { type: "need"; from: string; to?: string }
  | { type: "token"; from: string; to: string; token: string }
  | { type: "who" }
  | { type: "here"; from: string; id: string }
  | { type: "bye"; from: string };

/** タブを複製しても写らないよう、保存領域には置かない */
const me = crypto.randomUUID();
const channel = new BroadcastChannel("kasasagi");
const send = (message: Message) => channel.postMessage(message);

/** 使えると分かっている token だけを返す。ない間は undefined */
let offer: () => string | undefined = () => undefined;
const waiting = new Set<(token: string, from: string) => void>();
/** 上限まで待っても答えなかったタブ。答えが届くまで、次からは長く待たない */
const silent = new Set<string>();

let mine: string | undefined;
let others: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();
function change(next: ReadonlyMap<string, string>): void {
  others = next;
  for (const listen of listeners) listen();
}

channel.addEventListener("message", ({ data }: MessageEvent<Message>) => {
  switch (data?.type) {
    case "need": {
      // たずねられたときだけ、1 回だけ返す。受け取った側は、ほかへ伝えない
      const token = data.to === undefined || data.to === me ? offer() : undefined;
      if (token !== undefined) send({ type: "token", from: me, to: data.from, token });
      return;
    }
    case "token":
      if (data.to !== me || typeof data.token !== "string") return;
      silent.delete(data.from);
      for (const got of waiting) got(data.token, data.from);
      return;
    case "who":
      if (mine !== undefined) send({ type: "here", from: me, id: mine });
      return;
    case "here":
      if (others.get(data.from) !== data.id) change(new Map(others).set(data.from, data.id));
      seen.add(data.from);
      return;
    case "bye":
      change(new Map([...others].filter(([from]) => from !== data.from)));
  }
});

export function offerToken(find: () => string | undefined): void {
  offer = find;
}

/**
 * 答えられるタブは、この名前とタブの番号のロックを持つ。画面の処理が止まっている間も、ほかのタブから見える。
 * token は入れない。タブを閉じると、ブラウザが外す
 */
const READY = "kasasagi.ready.";
let unmark: (() => void) | undefined;
function mark(ready: boolean): void {
  if (ready === (unmark !== undefined)) return;
  unmark?.();
  unmark = undefined;
  if (!ready) return;
  const held = new Promise<void>((done) => {
    unmark = done;
  });
  // 使えないブラウザでは、示さない
  void (async () => navigator.locks.request(READY + me, () => held))().catch(() => undefined);
}
/** offer の答えが変わりうるときに呼ぶ */
export const markOffer = () => mark(offer() !== undefined);

/** 答えられると示している、ほかのタブ。分からなければ空 */
async function readyTabs(): Promise<string[]> {
  try {
    const { held = [] } = await navigator.locks.query();
    const names = held.map(({ name = "" }) => name).filter((name) => name.startsWith(READY));
    return names.map((name) => name.slice(READY.length)).filter((id) => id !== me);
  } catch {
    return [];
  }
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * ほかのタブに token をたずねる。届いたものを test で確かめ、使えるものが見つかったら true を返す。
 * 待つのは soon まで。答えられるのに答えていないタブがあれば、画面の処理が止まっているだけかもしれないので、
 * longest まで待つ
 */
export async function askToken(
  test: (token: string) => Promise<boolean>,
  soon = 500,
  longest = 5000,
): Promise<boolean> {
  const tried = new Set<string>();
  const answered = new Set<string>();
  let testing: Promise<unknown> = Promise.resolve();
  let isFound = false;
  let stop = () => {};
  const found = new Promise<void>((done) => {
    stop = done;
  });
  const got = (token: string, from: string) => {
    answered.add(from);
    if (tried.has(token)) return;
    tried.add(token);
    testing = testing.then(async () => {
      if (!waiting.has(got) || isFound || !(await test(token))) return;
      isFound = true;
      stop();
    });
  };
  const asked = new Set(await readyTabs());
  waiting.add(got);
  send({ type: "need", from: me });
  const end = performance.now() + longest;
  try {
    for (let wait = soon; ; wait = 100) {
      await Promise.race([found, pause(wait)]);
      const left = isFound ? [] : (await readyTabs()).filter((id) => !answered.has(id) && !silent.has(id));
      await testing;
      if (isFound) return true;
      if (left.length === 0) return false;
      if (performance.now() >= end) {
        for (const id of left) silent.add(id);
        return false;
      }
      // たずねたときには、まだ答えられなかったタブ
      for (const to of left.filter((id) => !asked.has(id))) {
        asked.add(to);
        send({ type: "need", from: me, to });
      }
    }
  } finally {
    waiting.delete(got);
  }
}

let seen = new Set<string>();
/** 開いているタブをたずね直す。知らせずに消えたタブを、一覧から外す */
export function refreshTabs(): void {
  seen = new Set();
  const round = seen;
  send({ type: "who" });
  setTimeout(() => {
    if (round === seen && [...others.keys()].some((from) => !round.has(from)))
      change(new Map([...others].filter(([from]) => round.has(from))));
  }, 1000);
}

/** このタブが開いたモデルを知らせる */
function announce(id: string): void {
  mine = id;
  send({ type: "here", from: me, id });
  refreshTabs();
}
window.addEventListener("pagehide", () => {
  mark(false);
  send({ type: "bye", from: me });
});
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  markOffer();
  if (mine !== undefined) announce(mine);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshTabs();
});

/** ほかのタブで開いているモデルの番号 */
export function useOpenModels(): ReadonlySet<string> {
  const now = useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => others,
  );
  return useMemo(() => new Set(now.values()), [now]);
}

export function useAnnounce(id: string | undefined): void {
  useEffect(() => {
    if (id !== undefined) announce(id);
  }, [id]);
}

// ---- モデルごとのタブ ----

const PREFIX = "kasasagi-";
export const urlOf = (id: string) => `${location.origin}${location.pathname}?model=${encodeURIComponent(id)}`;

/** ほかのタブから見つけられるように、タブに名前を付ける。複製したタブの名前も、ここで付け直す */
export function nameTab(id: string | undefined): void {
  window.name = id === undefined ? "" : PREFIX + id;
}

/**
 * 時間のかかる処理のあとに、モデルのタブを開く。終わってから開くと、ブラウザに止められることがあるので、
 * 押した直後に空のタブを開いておき、失敗したら閉じる。止められたら blocked が true になる
 * waiting は、それまで空のタブに出しておく文
 */
export async function openTabAfter(
  waiting: string,
  work: () => Promise<string>,
): Promise<{ id: string; blocked: boolean }> {
  const tab = window.open("", "_blank");
  if (tab) {
    const { document } = tab;
    document.title = "kasasagi";
    const p = document.createElement("p");
    p.textContent = waiting;
    document.body.append(p);
  }
  try {
    const id = await work();
    if (!tab || tab.closed) return { id, blocked: !openTab(id) };
    // すでに開いているタブがあれば、そちらへ移る
    if (new Set(others.values()).has(id) && openTab(id)) tab.close();
    else tab.location.replace(urlOf(id));
    return { id, blocked: false };
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/** モデルのタブを開く。あれば、読み直さずに切り替える。ブラウザに止められたら false */
export function openTab(id: string): boolean {
  const found = window.open("", PREFIX + id);
  if (!found) return false;
  let isNew = true;
  try {
    isNew = found.location.href === "about:blank";
  } catch {
    // 名前だけが残り、別のサイトを見ているタブ
  }
  if (isNew) found.location.replace(urlOf(id));
  found.focus();
  return true;
}
