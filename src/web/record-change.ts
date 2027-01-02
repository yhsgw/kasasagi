// 取り込めなかった定義の記録を、モデルの保存と一緒に変えるための、画面の側の控え。
// 取り込んだ分はモデルごとに覚えるので、元に戻しても、やり直しても、その時点の一覧が分かる。記録は、保存するまで変わらない。
import type { Renames } from "../core/compare/diff.ts";
import type { Other } from "../core/compare/evaluate.ts";
import { renamesBetween } from "../core/compare/lineage.ts";
import type { Skipped } from "../core/dialects/dialect.ts";
import type { Database, Model } from "../core/model.ts";
import {
  applyChange,
  isUnread,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
  type RecordChange,
  renameOwners,
  serializeNotImported,
  type Unread,
} from "../core/not-imported.ts";
import { fitTo, isFromDatabase } from "../core/not-imported-fit.ts";

/** ある時点の一覧。元になったモデルが同じ間は、同じものを使う */
interface State {
  /** 持ち主の名前が合っているモデル */
  at: Model;
  database: Database;
  items: readonly NotImportedItem[];
  /** 記録にあると分かっているもの。記録にこのほかのものがあれば、ほかで足されたもの */
  ids: readonly string[];
  /**
   * 一覧の出どころ。none は、記録がなかったとき。空の記録とは違い、抜けているものがないとは言えない。
   * unread は、記録を読めなかったとき。前の一覧が分からないので、ここに戻っても、記録には触らない
   */
  from: "list" | "none" | "unread";
  /** 取り込む前の一覧 */
  before?: State;
}
const states = new WeakMap<Model, State>();

/** 編集したあとのモデルに、一覧を引き継ぐ。取り込みで決めたものがあれば、そのままにする */
export function keepRecord(from: Model, to: Model): void {
  const state = states.get(from);
  if (state && !states.has(to)) states.set(to, state);
}

/** 覚えのないモデルは、取り込む前のもの */
function stateOf(model: Model, after: State | undefined): State | undefined {
  const own = states.get(model);
  if (own || !after) return own;
  let first = after;
  while (first.before) first = first.before;
  return first;
}

const namesSince = (now: Model, before: Model): Map<string, string> =>
  new Map([...renamesBetween(now, before).tables].map(([to, from]) => [from, to]));

/** saved の記録を、present のものにする変更。変えるものがなければ undefined */
export function changeFor(saved: Model, present: Model): RecordChange | undefined {
  if (saved === present) return undefined;
  const renamed = [...namesSince(present, saved)];
  const [known, here] = [states.get(saved), states.get(present)];
  const [have, want] = [known ?? stateOf(saved, here), here ?? stateOf(present, known)];
  if (!want || !have || want === have) return renamed.length > 0 ? { renamed } : undefined;
  if (want.from === "unread") return renamed.length > 0 ? { renamed } : undefined;
  const items = renameOwners(want.items, namesSince(present, want.at));
  return { renamed, set: { database: want.database, known: [...have.ids], items } };
}

/** 保存したあとの記録。読めない記録は、変えられない */
export const recordAfter = (
  found: NotImported | Unread | undefined,
  change: RecordChange | undefined,
): NotImported | Unread | undefined =>
  !change || (found && isUnread(found)) ? found : applyChange(found, change);

/** 控えから戻したモデルに、残っていた取り込みの分を付ける。present は、saved とは別のもの */
export function restoreRecord(saved: Model, present: Model, set: RecordChange["set"]): void {
  if (!set) return;
  const { database, known, items } = set;
  const before: State = { at: saved, database, items: [], ids: known, from: "list" };
  states.set(present, { at: present, database, items, ids: items.map((i) => i.id), from: "list", before });
}

/** 取り込みか取り入れの前と後 */
export interface Step {
  saved: Model;
  present: Model;
  next: Model;
  /** 今の記録。持ち主は、ファイルのとおり、保存したモデルでの名前。なければ undefined */
  found: NotImported | Unread | undefined;
}

/** 今の記録のとおりの一覧。known は、今まで覚えていたもの */
function stateFrom(saved: Model, found: Step["found"], known: State | undefined): State {
  const { notImported: items, database } =
    found && !isUnread(found) ? found : { notImported: [], database: saved.database };
  // 記録のなかったときに戻して保存すると、空の記録になる
  const isNone = !found || (known?.from === "none" && items.length === 0);
  const from = found && isUnread(found) ? "unread" : isNone ? "none" : "list";
  return { at: saved, database, items, ids: items.map((i) => i.id), from };
}

/** 保存したモデルの記録を読んだか、書き換えた。元に戻すとやり直すで、付けた印や作った記録を失わないように覚える */
export function recordRead(saved: Model, found: Step["found"]): void {
  const known = states.get(saved);
  if (known && !(found && isUnread(found))) Object.assign(known, stateFrom(saved, found, known));
}

/** 取り込む前の一覧。まだ保存していない取り込みがなければ、今の記録に合わせておく */
function begin({ saved, present, found }: Step): State {
  const [known, here] = [states.get(saved), states.get(present)];
  if (here && here !== known) return here;
  const now = stateFrom(saved, found, here);
  if (!here) {
    states.set(saved, now);
    states.set(present, now);
    return now;
  }
  return Object.assign(here, now);
}

function end(step: Step, before: State, set: NonNullable<RecordChange["set"]>): void {
  const { next, present } = step;
  const names = namesSince(next, before.at);
  const then: NotImported = {
    formatVersion: 1,
    database: before.database,
    notImported: renameOwners(before.items, names),
  };
  const after = applyChange(then, { renamed: [], set }) as NotImported;
  // 前の一覧が分からなければ、同じとは言えない
  if (before.from !== "unread" && serializeNotImported(after) === serializeNotImported(then)) {
    keepRecord(present, next);
    return;
  }
  const { database, notImported: items } = after;
  states.set(next, { at: next, database, items, ids: items.map((i) => i.id), from: "list", before });
}

/** すべてを置き換えて取り込んだ。next は、まだどこにも出していないもの */
export function recordImport(step: Step, skipped: readonly Skipped[]): void {
  const before = begin(step);
  const known = before.items.map((i) => i.id);
  end(step, before, { database: step.next.database, known, items: itemsFrom(step.next, skipped) });
}

/**
 * 比べて取り入れた。owners は、取り入れた違いのあるテーブルとビューの、取り入れたあとの名前。
 * 記録がなければ作らない。取り入れた分だけでは、ほかに抜けているものはないように見える
 */
export function recordAdoption(
  step: Step,
  other: Other,
  tables: Renames["tables"],
  owners: ReadonlySet<string>,
): void {
  if (!isFromDatabase(other)) return;
  const here = states.get(step.present);
  const known = states.get(step.saved);
  const isPending = here !== undefined && here !== known;
  if ((isPending ? here : stateFrom(step.saved, step.found, known)).from !== "list") return;
  const before = begin(step);
  const items = renameOwners(before.items, namesSince(step.next, before.at));
  const now: NotImported = { formatVersion: 1, database: before.database, notImported: [...items] };
  end(step, before, fitTo(now, step.next, other, tables, owners).set);
}
