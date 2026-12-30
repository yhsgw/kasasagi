// 途中で終わるときの片付け。作った側が、自分の作ったものだけを登録する。名前の形で探して消すことはしない。
import { closeSync, openSync, rmSync } from "node:fs";

const pending = new Set<() => void>();

function run(): void {
  // あとから作ったものを先に片付ける。フォルダを使っているプロセスを止めてから、フォルダを消すため
  for (const clean of [...pending].reverse()) {
    pending.delete(clean);
    try {
      clean();
    } catch {
      // 1 つ消せなくても、残りを片付ける
    }
  }
}

/** 終わるときにすることを登録する。返した関数を呼ぶと、登録を消す */
export function onExit(clean: () => void): () => void {
  if (!process.listeners("exit").includes(run)) process.on("exit", run);
  pending.add(clean);
  return () => void pending.delete(clean);
}

/**
 * 空のファイルを作り、途中で終わるときに片付けるよう登録する。すでに何かあれば、触らずに投げる。返した関数を呼ぶと、登録を消す。
 * 待たずに続けて行うので、作ってから登録するまでに、合図の処理は入らない。待つ open で作ると、
 * 片付けたあとにファイルができることがある。作る前に登録すると、ほかで作られたものを消すことがある
 */
export function createForNow(
  path: string,
  mode: number,
  clean = () => rmSync(path, { force: true }),
): () => void {
  const opened = openSync(path, "wx", mode);
  const cleaned = onExit(clean);
  closeSync(opened);
  return cleaned;
}

/** 終了の合図を受けたら、片付けてから、合図で終わったときと同じ終わり方をする */
export function cleanOnSignal(): void {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      run();
      process.kill(process.pid, signal);
    });
  }
}
