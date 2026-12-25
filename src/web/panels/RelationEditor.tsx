import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import {
  CARDINALITIES,
  type Cardinality,
  type Model,
  parentCardinality,
  type ReferentialAction,
  type Relation,
  relationKey,
} from "../../core/model.ts";
import type { Editing } from "../useDocument.ts";
import { Labeled, TextField } from "./fields.tsx";

const CARDINALITY_LABELS: Record<Cardinality, string> = {
  "0..1": "0 または 1 件",
  "1": "必ず 1 件",
  "0..n": "0 件以上",
  "1..n": "1 件以上",
};

const ACTION_LABELS: Record<ReferentialAction, string> = {
  noAction: "NO ACTION(既定。子があれば失敗)",
  restrict: "RESTRICT(子があれば、すぐに失敗)",
  cascade: "CASCADE(子にも及ぼす)",
  setNull: "SET NULL(子の値を NULL にする)",
  setDefault: "SET DEFAULT(子の値をデフォルトにする)",
};

/** 選べる動作。今の値が選べないものでも、見えるように加える */
function actionsOf(model: Model, field: "onDelete" | "onUpdate", now: ReferentialAction | undefined) {
  const actions = dialectOf(model)[field];
  return now === undefined || actions.includes(now)
    ? actions
    : [...new Set(["noAction" as const, ...actions, now])];
}

export function RelationEditor(
  props: Editing & {
    model: Model;
    relation: Relation;
    onChanged(key: string): void;
    onGo(table: string): void;
  },
) {
  const { model, relation, apply, attempt } = props;
  const key = relationKey(relation);
  const rename = (name: string) => {
    let next = key;
    const problem = attempt((m) => {
      const result = edit.updateRelation(m, key, { name });
      next = result.key;
      return result.model;
    });
    if (problem === undefined) props.onChanged(next);
    return problem;
  };
  const update = (patch: Omit<edit.RelationPatch, "name">) =>
    apply((m) => edit.updateRelation(m, key, patch).model);
  const action = (label: string, field: "onDelete" | "onUpdate") => {
    const actions = actionsOf(model, field, relation[field]);
    if (actions.length === 0) return null;
    return (
      <Labeled label={label}>
        <select
          aria-label={label}
          value={relation[field] ?? "noAction"}
          onChange={(e) => update({ [field]: e.target.value as ReferentialAction })}
        >
          {actions.map((a) => (
            <option key={a} value={a}>
              {ACTION_LABELS[a]}
            </option>
          ))}
        </select>
      </Labeled>
    );
  };
  return (
    <section className="editor" aria-label="リレーションの編集">
      <div className="editor-head">
        <Labeled label="制約の名前">
          <TextField label="制約の名前" value={relation.name} onCommit={rename} />
        </Labeled>
        <Labeled label="親 1 件に対する子の件数">
          <select
            aria-label="子の件数"
            value={relation.childCardinality}
            onChange={(e) => update({ childCardinality: e.target.value as Cardinality })}
          >
            {CARDINALITIES.map((c) => (
              <option key={c} value={c}>
                {CARDINALITY_LABELS[c]}
              </option>
            ))}
          </select>
        </Labeled>
        {action("親を削除したとき", "onDelete")}
        {action("親のキーを変えたとき", "onUpdate")}
        <button type="button" className="danger" onClick={() => apply((m) => edit.deleteRelation(m, key))}>
          リレーションを削除
        </button>
      </div>
      <div className="editor-body">
        <table className="grid narrow">
          <thead>
            <tr>
              {(["parent", "child"] as const).map((side) => (
                <th key={side}>
                  {side === "parent" ? "親: " : "子: "}
                  <button
                    type="button"
                    aria-label={`${relation[side].table} へ移る`}
                    onClick={() => props.onGo(relation[side].table)}
                  >
                    {relation[side].table}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {relation.parent.columns.map((c, i) => (
              <tr key={c}>
                <td>{c}</td>
                <td>{relation.child.columns[i]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          子 1 件に対する親は{CARDINALITY_LABELS[parentCardinality(model, relation)]}
          (子のカラムの「必須」から決まります)。カラムの対応を変えるときは、作り直してください。
        </p>
      </div>
    </section>
  );
}
