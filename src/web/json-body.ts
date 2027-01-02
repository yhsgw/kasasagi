// 大きなモデルを、画面を止めずに JSON にする。1,000 テーブルを一度に変換すると、編集の途中で引っかかる。

/** 続けて変換してよい長さ(ミリ秒)。過ぎたら、待っている操作と描画に譲る */
const SLICE = 8;

/** 隠れたタブでも遅くならない休み方。setTimeout は、隠れると 1 秒ごとにまとめられる */
const channel = new MessageChannel();
const resting: (() => void)[] = [];
channel.port1.onmessage = () => resting.shift()?.();
const rest = () =>
  new Promise<void>((done) => {
    resting.push(done);
    channel.port2.postMessage(null);
  });

/** depth は、中へ分け入る深さ。その先は、まとめて変換する */
function* pieces(value: unknown, depth: number): Generator<string> {
  if (depth === 0 || typeof value !== "object" || value === null) {
    yield JSON.stringify(value);
    return;
  }
  const isList = Array.isArray(value);
  const items = (isList ? value.entries() : Object.entries(value)) as Iterable<[string | number, unknown]>;
  let mark = isList ? "[" : "{";
  for (const [key, item] of items) {
    if (item === undefined) continue;
    yield isList ? mark : `${mark}${JSON.stringify(key)}:`;
    yield* pieces(item, depth - 1);
    mark = ",";
  }
  if (mark !== ",") yield mark;
  yield isList ? "]" : "}";
}

/** isUrgent が true を返す間は、休まずに終わらせる */
export async function jsonBody(value: unknown, isUrgent: () => boolean): Promise<Blob> {
  const encoder = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let text = "";
  let until = performance.now() + SLICE;
  for (const piece of pieces(value, 3)) {
    text += piece;
    if (performance.now() < until) continue;
    parts.push(encoder.encode(text));
    text = "";
    if (!isUrgent()) await rest();
    until = performance.now() + SLICE;
  }
  parts.push(encoder.encode(text));
  return new Blob(parts);
}
