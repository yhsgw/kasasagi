// マウスや指で押している間か。押している間に行がずれると、離したときに別の所に当たり、押したことが効かなくなる。

let pressing = false;
let ending: ReturnType<typeof setTimeout> | undefined;
const waiting = new Set<() => void>();

function start(): void {
  clearTimeout(ending);
  pressing = true;
}

function end(): void {
  if (!pressing) return;
  clearTimeout(ending);
  // click は、離した知らせのすぐあとに届く。それが済んでから、終わったことにする
  ending = setTimeout(() => {
    pressing = false;
    const ready = [...waiting];
    waiting.clear();
    for (const act of ready) act();
  });
}

if (typeof window !== "undefined") {
  // タッチ画面では、指を離したあとに、マウスの知らせが届き、そこで欄を離れる
  for (const type of ["pointerdown", "mousedown"]) window.addEventListener(type, start, true);
  // 離したことが届かないとき(メニューが開く、ほかのウィンドウへ移る)も、待ったままにしない
  for (const type of ["pointerup", "pointercancel", "mouseup", "contextmenu", "dragend", "keydown"])
    window.addEventListener(type, end, true);
  // 画面の外で離したときなど。ボタンを押していない動きが届いたら、もう離している
  window.addEventListener("pointermove", (e) => e.buttons === 0 && end(), true);
  window.addEventListener("blur", (e) => e.target === window && end());
}

/** 押している間なら、終わったあとに act を呼ぶことにして、true を返す */
export function afterPress(act: () => void): boolean {
  if (pressing) waiting.add(act);
  return pressing;
}
