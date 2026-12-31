// ほかの変更の反映と人の編集を、画面と同じ順に重ねる、テストの部品。
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { adopt } from "../src/core/compare/adopt.ts";
import { choose, type Plan, planOf } from "../src/core/compare/choose.ts";
import { compareWith, judge, type Other } from "../src/core/compare/evaluate.ts";
import { follow, renamesBetween, startLineage } from "../src/core/compare/lineage.ts";
import { type Pairing, pairingsOf, renamesFrom } from "../src/core/compare/renames.ts";
import { updateColumn, updateTable } from "../src/core/edit.ts";
import { parseModel, serializeModel } from "../src/core/file.ts";
import { placeAdded } from "../src/core/layout.ts";
import { type Index, type Model, relationKey, type Table } from "../src/core/model.ts";
import {
  addUnchecked,
  bring,
  describeOutside,
  placeReturned,
  type Remaining,
  remainingOf,
  type Unchecked,
} from "../src/core/outside.ts";
import { translator } from "../src/i18n/message.ts";

export const shop = startLineage(placeAdded(parseModel(readFileSync("examples/shop.kasasagi.json", "utf8"))));
export const read = (m: Model) => parseModel(serializeModel(m));

/** 画面と同じ順に、ほかの変更の反映と、人の編集を重ねる */
export class Screen {
  present: Model;
  unchecked: Unchecked | undefined;
  private known?: { present: Model; unchecked: Unchecked | undefined; value: Remaining | undefined };
  constructor(start: Model = shop) {
    this.present = start;
  }
  outside(change: (m: Model) => Model): this {
    const [before, earlier] = [this.present, this.remaining?.left];
    const file = read(change(before));
    const next = bring(before, before, file).present;
    this.present = next === before ? before : follow(before, () => next);
    this.unchecked = addUnchecked(earlier, before, this.present, file);
    return this;
  }
  edit(change: (m: Model) => Model): this {
    this.unchecked = this.remaining?.left;
    this.present = follow(this.present, change);
    return this;
  }
  get remaining(): Remaining | undefined {
    // 画面と同じように、モデルが変わるまで答えを覚える
    if (this.known?.present !== this.present || this.known.unchecked !== this.unchecked) {
      const { present, unchecked } = this;
      this.known = { present, unchecked, value: unchecked && remainingOf(unchecked, present) };
    }
    return this.known.value;
  }
  get said(): string[] {
    const left = this.remaining;
    return left ? describeOutside(left).map((text) => translator("ja").say(text)) : [];
  }
  plan(...pairs: Pairing[]): Plan {
    const base = this.unchecked?.base as Model;
    const left = this.remaining;
    const model = (left && remainingOf(left.left, this.present, pairs)?.target) ?? base;
    const theirs = { kind: "checked", database: base.database } as const;
    const other: Other = { model, skipped: [], theirs, checked: base };
    const known = pairingsOf(renamesBetween(this.present, base, left?.left.same));
    const renames = renamesFrom([...known, ...pairs], this.present, model);
    const found = compareWith(this.present, other, renames);
    const report = judge({
      mine: this.present,
      file: "",
      other,
      renames,
      found,
      recorded: new Set(),
      matched: new Set(),
      reviewedFile: "",
      ignore: [],
    });
    return planOf(this.present, other, renames, found, report);
  }
  revert(wanted: (id: string) => boolean, ...pairs: Pairing[]): this {
    const plan = this.plan(...pairs);
    const base = this.unchecked?.base as Model;
    const ids = choose(plan, new Set(), [...plan.differences.keys()].filter(wanted));
    expect(ids.size).toBeGreaterThan(0);
    const { renames } = plan;
    const left = this.remaining?.left;
    return this.edit((m) =>
      placeReturned(adopt(plan, m, ids, (x) => x).model, base, this.present, left && { left, renames }),
    );
  }
}
export const all = () => true;
export const design = (m: Model) => ({
  ...read(m),
  tables: Object.fromEntries(read(m).tables.map((t) => [t.name, t])),
});
export const tableOf = (m: Model, name: string) => m.tables.find((t) => t.name === name) as Table;

export const patchTable = (name: string, change: (t: Table) => Partial<Table>) => (m: Model) => ({
  ...m,
  tables: m.tables.map((t) => (t.name === name ? { ...t, ...change(t) } : t)),
});

type Edit = (m: Model) => Model;
/** 1 つの項目だけの変更。row が同じものは、一覧の 1 行にまとまる */
export interface Change {
  row: string;
  field: string;
  apply: Edit;
}
/** モデルにあるものから、項目ごとの変更を並べる。by は、変えた人ごとに違う文字 */
export const changesIn = (m: Model, by: string): Change[] => {
  const described = (
    row: string,
    at: (m: Model, patch: { logicalName?: string; comment?: string }) => Model,
  ) =>
    (["logicalName", "comment"] as const).map((field) => ({
      row: `${row}:description`,
      field,
      apply: (x: Model) => at(x, { [field]: `${field} ${by}` }),
    }));
  /** 今とも、もう 1 人とも違う動作 */
  const other = (now: string | undefined) =>
    (["cascade", "setNull", "restrict"] as const).filter((x) => x !== now)[by === "x" ? 0 : 1];
  return [
    ...m.tables.flatMap((t) => [
      ...described(`table:${t.name}`, (x, patch) => updateTable(x, t.name, patch)),
      ...t.columns.flatMap((c) =>
        described(`column:${t.name}.${c.name}`, (x, patch) => updateColumn(x, t.name, c.name, patch)),
      ),
      ...(t.indexes ?? []).flatMap(({ name, unique, columns }) => {
        const patch = (change: Partial<Index>) =>
          patchTable(t.name, (x) => ({
            indexes: x.indexes?.map((i) => (i.name === name ? { ...i, ...change } : i)),
          }));
        const reversed = columns.map(
          (c) => ({ ...c, order: c.order === "desc" ? undefined : "desc" }) as const,
        );
        const row = `index:${t.name}.${name}`;
        return unique
          ? []
          : [
              { row, field: "columns", apply: patch({ columns: reversed }) },
              { row, field: "kind", apply: patch({ unique: true }) },
            ];
      }),
    ]),
    ...m.relations.flatMap((r) =>
      (["onDelete", "onUpdate"] as const).map((field) => ({
        row: `relation:${relationKey(r)}`,
        field,
        apply: (x: Model): Model => ({
          ...x,
          relations: x.relations.map((y) =>
            relationKey(y) === relationKey(r) ? { ...y, [field]: other(r[field]) } : y,
          ),
        }),
      })),
    ),
  ];
};
