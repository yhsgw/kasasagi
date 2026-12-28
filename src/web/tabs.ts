// 同じ kasasagi のほかのタブとのやり取り。token を分けてもらうことと、同じモデルを開いているかを知ること。
// 届くのは、同じブラウザで、URL の番号とポートが同じタブだけ。
import { useEffect, useMemo, useSyncExternalStore } from "react";

type Message =
  | { type: "need"; from: string }
  | { type: "token"; to: string; token: string }
  | { type: "who" }
  | { type: "here"; from: string; id: string }
  | { type: "bye"; from: string };

/** タブを複製しても写らないよう、保存領域には置かない */
const me = crypto.randomUUID();
const channel = new BroadcastChannel("kasasagi");
const send = (message: Message) => channel.postMessage(message);

/** 使えると分かっている token だけを返す。ない間は undefined */
let offer: () => string | undefined = () => undefined;
const waiting = new Set<(token: string) => void>();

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
      const token = offer();
      if (token !== undefined) send({ type: "token", to: data.from, token });
      return;
    }
    case "token":
      if (data.to === me && typeof data.token === "string") for (const got of waiting) got(data.token);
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

/** ほかのタブに token をたずねる。届いたものを test で確かめ、使えるものが見つかったら true を返す */
export function askToken(test: (token: string) => Promise<boolean>, wait = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const tried = new Set<string>();
    let testing: Promise<unknown> = Promise.resolve();
    const finish = (found: boolean) => {
      waiting.delete(got);
      resolve(found);
    };
    const got = (token: string) => {
      if (tried.has(token)) return;
      tried.add(token);
      testing = testing.then(async () => {
        if (waiting.has(got) && (await test(token))) finish(true);
      });
    };
    waiting.add(got);
    send({ type: "need", from: me });
    setTimeout(() => void testing.then(() => finish(false)), wait);
  });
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
window.addEventListener("pagehide", () => send({ type: "bye", from: me }));
window.addEventListener("pageshow", (e) => {
  if (e.persisted && mine !== undefined) announce(mine);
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
