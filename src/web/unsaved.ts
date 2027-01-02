// 保存していない編集の控えを、サーバーに残す。画面が落ちても、次に開いたときに戻せる。
// 残せなくても、編集と保存は止めない。
import { message, type Text } from "../i18n/message.ts";
import {
  ApiError,
  dropUnsaved,
  keepUnsaved,
  type Leftover,
  type LeftoverOf,
  listUnsaved,
  loadLeftovers,
  type Target,
  takeUnsaved,
} from "./api.ts";
import type { Doc } from "./useDocument.ts";

/** 手が止まってから送るまで(ミリ秒) */
const QUIET = 1000;
/** 編集が続いていても、送るまでの長さの上限 */
const LONGEST = 5000;
/** 前に開いていたタブが、読み直しなどで消えるのを待つ長さ */
const CLOSING = 2000;

/** この画面の編集の番号。タブを複製しても写らないよう、保存領域には置かない */
export const EDIT = crypto.randomUUID();

/** 開いている間だけ、この名前と編集の番号のロックを持つ。落ちても、ブラウザが外す */
const EDITING = "kasasagi.editing.";
void (async () => navigator.locks.request(EDITING + EDIT, () => new Promise(() => {})))().catch(
  () => undefined,
);

/** 編集しているタブが、もうないか。wait は、なくなるのを待つ長さ */
async function isLeft({ edit }: Leftover, wait: number): Promise<boolean> {
  if (!navigator.locks) return true;
  try {
    if (wait === 0) return await navigator.locks.request(EDITING + edit, { ifAvailable: true }, Boolean);
    return await navigator.locks.request(EDITING + edit, { signal: AbortSignal.timeout(wait) }, () => true);
  } catch {
    return false;
  }
}

export interface Found {
  enabled: boolean;
  /** 尋ねてよいもの。新しい順 */
  left: Leftover[];
  /** ほかのタブが編集している。読み直した直後で、前のタブがまだ消えていないだけかもしれない */
  held: Leftover[];
}

/** 「モデルを開く」に出すもの。開いているタブが編集しているものは省く。読めなければ、出さない */
export async function findLeftAnywhere(): Promise<LeftoverOf[]> {
  const { edits } = await loadLeftovers().catch(() => ({ edits: [] }));
  const free = await Promise.all(edits.map((e) => isLeft(e, 0)));
  return edits.filter((_, i) => free[i]);
}

export async function findLeft(target: Target): Promise<Found> {
  const { enabled, edits } = await listUnsaved(target);
  const others = edits.filter((e) => e.edit !== EDIT);
  const free = await Promise.all(others.map((e) => isLeft(e, 0)));
  return { enabled, left: others.filter((_, i) => free[i]), held: others.filter((_, i) => !free[i]) };
}

/** 閉じるところだったタブの編集だけを、待って返す */
export async function waitLeft(held: readonly Leftover[]): Promise<Leftover[]> {
  const free = await Promise.all(held.map((e) => isLeft(e, CLOSING)));
  return held.filter((_, i) => free[i]);
}

/** 残せない理由。決まった種類だけを伝える */
function whyNot(e: unknown): Text {
  if (!(e instanceof ApiError)) return message("unsaved.otherReason");
  if (e.status === 0 || e.code === "token") return message("unsaved.offline");
  return e.code === "unsaved" ? e.text : message("unsaved.otherReason");
}

const isHidden = () => document.visibilityState === "hidden";

/** 画面の編集を見て、時期を決めて送る。1 つずつ送り、重ねない */
export class Keeper {
  private doc: Doc | undefined;
  private enabled: boolean | undefined;
  /** サーバーに残っている見込みのもの。送っても、残ったかが分からないときも入れておく */
  private kept: Target | undefined;
  /** 最後に残せた内容と、そのもと。もとは、同じなら送り直さない */
  private last: Pick<Doc, "revision" | "saved"> & { content: Doc["saved"] | undefined } = {
    revision: null,
    saved: undefined as never,
    content: undefined,
  };
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** 送っていない編集を始めた時刻 */
  private since: number | undefined;
  private running: Promise<void> | undefined;
  private again = false;
  private readonly tell: (problem: Text | undefined) => void;

  /** tell は、残せなかった理由か、残せたときは undefined を受け取る */
  constructor(tell: (problem: Text | undefined) => void) {
    this.tell = tell;
  }

  /** サーバーが残すかどうかが分かるまでは、送らない */
  enable(enabled: boolean): void {
    this.enabled = enabled;
    if (this.doc) this.plan(this.doc);
  }

  /** 画面の内容が変わるたびに呼ぶ */
  see(doc: Doc | undefined): void {
    const before = this.doc;
    this.doc = doc;
    if (!doc) return;
    const isSame =
      before?.history.present === doc.history.present &&
      before.saved === doc.saved &&
      before.revision === doc.revision;
    if (!isSame) this.plan(doc);
  }

  private plan(doc: Doc): void {
    if (!this.enabled) return;
    if (doc.history.present === doc.saved) {
      this.cancel();
      // 送っているところなら、終わってから消す
      if (this.kept || this.running) void this.flush();
      return;
    }
    const now = performance.now();
    this.since ??= now;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), Math.min(QUIET, this.since + LONGEST - now));
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.timer = this.since = undefined;
  }

  /** まだ送っていない編集があれば、待たずに送る */
  hurry(): void {
    if (this.timer !== undefined) void this.flush();
  }

  private flush(): Promise<void> {
    this.cancel();
    this.again = true;
    this.running ??= (async () => {
      while (this.again) {
        this.again = false;
        await this.send();
      }
      this.running = undefined;
    })();
    return this.running;
  }

  private async send(): Promise<void> {
    const { doc, last } = this;
    if (!doc) return;
    const { revision, saved } = doc;
    const content = doc.history.present;
    if (content === saved) {
      if (!this.kept) return;
      // 消せなければ、次に開いたときに、利用者が選ぶ
      await dropUnsaved(this.kept, EDIT).then(
        () => this.forget(),
        () => undefined,
      );
      return;
    }
    const isBaseKept = last.revision === revision && last.saved === saved;
    if (isBaseKept && last.content === content) return;
    const target = { id: doc.id, place: doc.place };
    const base = { revision, model: saved };
    this.kept = target;
    try {
      await keepUnsaved(target, EDIT, content, isBaseKept ? undefined : base, isHidden).catch((e) => {
        // サーバーが起動し直されて、もとを忘れている
        if (isBaseKept && e instanceof ApiError && e.code === "base")
          return keepUnsaved(target, EDIT, content, base, isHidden);
        throw e;
      });
      this.last = { revision, saved, content };
      this.tell(undefined);
    } catch (e) {
      this.last = { ...this.last, saved: undefined as never };
      this.tell(whyNot(e));
    }
  }

  private forget(): void {
    this.kept = undefined;
    this.last = { revision: null, saved: undefined as never, content: undefined };
  }

  /** 残っていた編集を、この画面のものにする。doc は、これから図に出すもの。次に編集するまで、送り直さない */
  async take(edit: string, version: string, doc: Doc): Promise<void> {
    await this.running;
    const target = { id: doc.id, place: doc.place };
    await takeUnsaved(target, edit, EDIT, version);
    this.kept = target;
    this.last = { revision: doc.revision, saved: doc.saved, content: doc.history.present };
  }
}
