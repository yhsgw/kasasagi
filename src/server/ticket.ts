// ブラウザを自動で開くときの、一度だけ使える合言葉。ブラウザを開くコマンドの引数は、同じ PC の
// ほかの利用者からも見えるので、token の代わりにこれを渡す。
import { timingSafeEqual } from "node:crypto";

const LIFETIME = 60_000;

export function same(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class Ticket {
  private code: string | undefined;
  private readonly deadline: number;
  private readonly now: () => number;

  /** 作ったときから数える。待ち受けを始めるときに作る */
  constructor(code: string, now = () => performance.now()) {
    this.code = code;
    this.now = now;
    this.deadline = now() + LIFETIME;
  }

  /** 合っていれば、使い切って true を返す。まちがっていても、正しい合言葉は捨てない */
  take(given: string): boolean {
    if (this.now() >= this.deadline) this.code = undefined;
    if (this.code === undefined || !same(given, this.code)) return false;
    this.code = undefined;
    return true;
  }
}
