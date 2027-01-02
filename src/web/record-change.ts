// 取り込めなかった定義の記録を、モデルの保存と一緒に変えるための、画面の側の控え。
// 取り込んだ分はモデルごとに覚えるので、元に戻しても、やり直しても、その時点の一覧が分かる。記録は、保存するまで変わらない。
import type { Renames } from "../core/compare/diff.ts";
import type { Other } from "../core/compare/evaluate.ts";
import { renamesBetween } from "../core/compare/lineage.ts";
import type { Database, Model } from "../core/model.ts";
import {
  applyChange,
  isUnread,
  type NotImported,
  type NotImportedItem,
  type RecordChange,
  renameOwners,
  serializeNotImported,
  type Unread,
} from "../core/not-imported.ts";
import { fitTo, isFromDatabase, replaceBy, type Seen } from "../core/not-imported-fit.ts";

/** ある時点の一覧。元になったモデルが同じ間は、同じものを使う */
interface State {
  /** 持ち主の名前が合っているモデル */
  at: Model;
  database: Database;
  items: readonly NotImportedItem[];
  /** 記録にあると分かっているもの。記録にこのほかのものがあれば、ほかで足されたもの */
  ids: readonly string[];
  /** 記録を読めなかった。前の一覧が分からないので、ここに戻っても、記録には触らない */
  isUnknown: boolean;
  /** 記録がなかった。空の記録とは違い、抜けているものがないとは言えない */
  isNone?: boolean;
  /** 取り込む前の一覧 */
  before?: State;
  /** 元に戻すとやり直すで行き来するもの。自分も入る */
  family: State[];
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
  if (want.isUnknown) return renamed.length > 0 ? { renamed } : undefined;
  const items = renameOwners(want.items, namesSince(present, want.at));
  return { renamed, set: { database: want.database, known: [...have.ids], items } };
}

/** 保存したあとの記録。読めない記録は、変えられない */
export const recordAfter = (
  found: NotImported | Unread | undefined,
  change: RecordChange | undefined,
): NotImported | Unread | undefined =>
  !change || (found && isUnread(found)) ? found : applyChange(found, change);

function newState(at: Model, list: Pick<NotImported, "database" | "notImported">, before?: State): State {
  const { database, notImported: items } = list;
  const family = before?.family ?? [];
  const state: State = { at, database, items, ids: items.map((i) => i.id), isUnknown: false, family };
  if (before) state.before = before;
  family.push(state);
  return state;
}

/** 控えから戻したモデルに、残っていた取り込みの分を付ける。present は、saved とは別のもの */
export function restoreRecord(saved: Model, present: Model, set: RecordChange["set"]): void {
  if (!set) return;
  const { database, known, items } = set;
  const before = newState(saved, { database, notImported: [] });
  before.ids = known;
  states.set(present, newState(present, { database, notImported: items }, before));
}

/** 取り込みか取り入れの前と後 */
export interface Step {
  saved: Model;
  present: Model;
  next: Model;
  /** 今の記録。持ち主は、ファイルのとおり、保存したモデルでの名前。なければ undefined */
  found: NotImported | Unread | undefined;
}

/** 保存したモデルの一覧を、今の記録のとおりにする。あとから足されたものは、どの時点に戻しても残す */
function catchUp(state: State, saved: Model, found: NotImported): void {
  const { database, notImported: items } = found;
  const added = items.filter((i) => !state.ids.includes(i.id));
  for (const other of state.family) {
    const missing = other === state ? [] : added.filter((i) => !other.ids.includes(i.id));
    if (missing.length === 0) continue;
    other.items = [...other.items, ...renameOwners(missing, namesSince(other.at, saved))];
    other.ids = [...other.ids, ...missing.map((i) => i.id)];
  }
  // 記録のなかったときに戻して保存すると、空の記録になる
  const isNone = state.isNone === true && items.length === 0;
  Object.assign(state, { at: saved, database, items, ids: items.map((i) => i.id), isUnknown: false, isNone });
}

/** 画面から記録を書き換えた。付けた印と、作った記録を、元に戻すとやり直すで失わないようにする */
export function recordWritten(saved: Model, found: Step["found"]): void {
  const state = states.get(saved);
  if (state && found && !isUnread(found)) catchUp(state, saved, found);
}

/** 取り込む前の一覧。まだ保存していない取り込みがなければ、今の記録に合わせておく */
function begin({ saved, present, found }: Step): State {
  const [known, here] = [states.get(saved), states.get(present)];
  const list = found && !isUnread(found) ? found : undefined;
  if (here && here !== known) {
    // 保存するまでの間に、ほかで足されたものも覚える。元に戻して保存したときに、消さないようにするため
    const base = stateOf(saved, here);
    if (list && base && base !== here) catchUp(base, saved, list);
    return here;
  }
  const now = here ?? newState(saved, list ?? { database: saved.database, notImported: [] });
  // 記録がなくなっていても、覚えている一覧は捨てない
  if (here && list) catchUp(here, saved, list);
  now.isUnknown = found !== undefined && list === undefined;
  if (!here) now.isNone = found === undefined;
  states.set(saved, now);
  states.set(present, now);
  return now;
}

/** isWhole は、図をすべて置き換えたとき。記録がなかったときの続きではなくなる */
function end(step: Step, before: State, set: NonNullable<RecordChange["set"]>, isWhole = false): void {
  const { next, present } = step;
  const names = namesSince(next, before.at);
  const then: NotImported = {
    formatVersion: 1,
    database: before.database,
    notImported: renameOwners(before.items, names),
  };
  const after = applyChange(then, { renamed: [], set }) as NotImported;
  // 前の一覧が分からないか、記録のファイルがなくなっていれば、同じでも書く
  const isThere = !before.isUnknown && (step.found !== undefined || before.items.length === 0);
  const isNews = isWhole && before.isNone && step.found !== undefined;
  if (isThere && !isNews && serializeNotImported(after) === serializeNotImported(then)) {
    keepRecord(present, next);
    return;
  }
  states.set(next, newState(next, after, before));
}

/** すべてを置き換えて取り込んだ。next は、まだどこにも出していないもの */
export function recordImport(step: Step, imported: Omit<Seen, "model">): void {
  const { present, next } = step;
  const before = begin(step);
  const notImported = renameOwners(before.items, namesSince(present, before.at));
  const set = replaceBy({ database: before.database, notImported }, present, { ...imported, model: next });
  end(step, before, set, true);
}

/**
 * 比べて取り入れた。owners は、取り入れた違いのあるテーブルとビューの、取り入れたあとの名前。
 * 記録がなければ、作らない。取り入れた分だけでは、ほかに抜けているものはないように見える
 */
export function recordAdoption(
  step: Step,
  other: Other,
  tables: Renames["tables"],
  owners: ReadonlySet<string>,
): void {
  if (!isFromDatabase(other)) return;
  const here = states.get(step.present);
  const { found } = step;
  if (here && here !== states.get(step.saved)) {
    if (here.isNone || here.isUnknown) return;
  } else if (!found || isUnread(found) || (here?.isNone && found.notImported.length === 0)) return;
  const before = begin(step);
  const items = renameOwners(before.items, namesSince(step.next, before.at));
  const now: NotImported = { formatVersion: 1, database: before.database, notImported: [...items] };
  end(step, before, fitTo(now, step.next, other, tables, owners).set);
}
