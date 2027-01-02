// 画面とファイルの代わりになって、取り込めなかったものの記録を変える。画面と同じ順に呼ぶ。
import type { Other } from "../src/core/compare/evaluate.ts";
import { follow, startLineage } from "../src/core/compare/lineage.ts";
import type { Skipped } from "../src/core/dialects/dialect.ts";
import { renameTable } from "../src/core/edit.ts";
import { emptyModel, type Model } from "../src/core/model.ts";
import {
  applyChange,
  isUnread,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
  readNotImported,
  serializeNotImported,
  UNREAD,
} from "../src/core/not-imported.ts";
import type { Seen } from "../src/core/not-imported-fit.ts";
import {
  changeFor,
  keepRecord,
  recordAdoption,
  recordImport,
  recordWritten,
} from "../src/web/record-change.ts";

export const modelOf = (...names: string[]): Model => ({
  ...emptyModel("m", "postgresql"),
  tables: names.map((name) => ({ name, columns: [{ name: "id", type: "integer" }] })),
});
export const check = (table: string, name: string, detail = name): Skipped => ({
  ...{ code: "check", name: `${table}.${name}`, detail, table },
});
export const recordOf = (model: Model, ...skipped: Skipped[]): NotImported => ({
  ...{ formatVersion: 1, database: model.database, notImported: itemsFrom(model, skipped) },
});
export const brief = (items: readonly NotImportedItem[] = []) =>
  items.map((i) => `${i.name}@${i.table}${i.handled ? "+" : ""}`).sort();

export class Session {
  saved: Model;
  present: Model;
  file: NotImported | undefined;
  /** ファイルが壊れている */
  isBroken = false;
  readonly past: Model[] = [];
  constructor(model: Model, file?: NotImported) {
    this.saved = this.present = startLineage(model);
    this.file = file;
  }
  private go(next: Model): this {
    keepRecord(this.present, next);
    this.past.push(this.present);
    this.present = next;
    return this;
  }
  edit = (change: (m: Model) => Model) => this.go(follow(this.present, change));
  rename = (from: string, to: string) => this.edit((m) => renameTable(m, from, to));
  redo(next: Model): this {
    this.past.push(this.present);
    this.present = next;
    return this;
  }
  /** 画面から記録を書き換えた */
  write(...items: NotImportedItem[]): this {
    this.file = { formatVersion: 1, database: this.saved.database, notImported: items };
    recordWritten(this.saved, this.file);
    return this;
  }
  get step() {
    return { saved: this.saved, present: this.present, found: this.isBroken ? UNREAD : this.file };
  }
  import = (model: Model, ...skipped: Skipped[]) => this.importSeen(model, { skipped });
  importSeen(model: Model, seen: Omit<Seen, "model">): this {
    const next = follow(this.present, () => model);
    recordImport({ ...this.step, next }, seen);
    return this.go(next);
  }
  /** after は、取り入れたあとのモデル。省くと、テーブルは変わらない */
  adopt(other: Other, owners: string[], tables = new Map<string, string>(), after?: Model): this {
    const next = follow(this.present, (m) => after ?? { ...m });
    recordAdoption({ ...this.step, next }, other, tables, new Set(owners));
    return this.go(next);
  }
  undo(): this {
    this.present = this.past.pop() as Model;
    return this;
  }
  get change() {
    return changeFor(this.saved, this.present);
  }
  save(): this {
    if (this.change && !this.isBroken) {
      const file = applyChange(this.file, this.change);
      // 書いたものは、必ず読み直せる
      const read = file && readNotImported(Buffer.from(serializeNotImported(file)));
      if (read && isUnread(read)) throw new Error("読めない記録を書きました");
      this.file = read;
    }
    this.saved = this.present;
    return this;
  }
  get items() {
    return brief(this.file?.notImported);
  }
}
