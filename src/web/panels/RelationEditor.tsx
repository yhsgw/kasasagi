// リレーションの編集欄。制約の名前、件数、動作と、子のカラムの「必須」を変える。
import { useId } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import { atMostOne } from "../../core/dialects/keys.ts";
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
import type { Key, PlainKey } from "../../i18n/message.ts";
import { Rich, useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { isKeyColumn, Labeled, NotNullBox, TextField } from "./fields.tsx";

const CARDINALITY_LABELS = {
  "0..1": "relationship.zeroOrOne",
  "1": "relationship.one",
  "0..n": "relationship.zeroOrMore",
  "1..n": "relationship.oneOrMore",
} as const satisfies Record<Cardinality, Key>;

const ACTION_LABELS = {
  noAction: "relationship.noAction",
  restrict: "relationship.restrict",
  cascade: "relationship.cascade",
  setNull: "relationship.setNull",
  setDefault: "relationship.setDefault",
} as const satisfies Record<ReferentialAction, Key>;

/** 選べる動作。今の値が選べないものでも、見えるように加える */
function actionsOf(model: Model, field: "onDelete" | "onUpdate", now: ReferentialAction | undefined) {
  const actions = dialectOf(model)[field];
  return now === undefined || actions.includes(now)
    ? actions
    : [...new Set(["noAction" as const, ...actions, now])];
}

/** 選んだ件数のうち、モデルの制約や DDL では守られない部分の説明。誤りではないので、注意としては出さない */
function cardinalityNotes(model: Model, { child, childCardinality }: Relation): PlainKey[] {
  const upper = !childCardinality.endsWith("n");
  const table = edit.findTable(model, child.table);
  // ユニーク制約もインデックスもない DB では、制約を足せない
  const unguarded = !dialectOf(model).noIndexes && !atMostOne(table, child.columns);
  return [
    ...(upper && unguarded ? (["relationship.unguarded"] as const) : []),
    ...(childCardinality.startsWith("1") ? (["relationship.leastOne"] as const) : []),
  ];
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
  const t = useText();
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
  const id = useId();
  const notes = cardinalityNotes(model, relation);
  const child = edit.findTable(model, relation.child.table);
  const others = model.relations.filter((r) => r.child.table === child.name && relationKey(r) !== key);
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
              {t(ACTION_LABELS[a])}
            </option>
          ))}
        </select>
      </Labeled>
    );
  };
  return (
    <section className="editor" aria-label={t("relationship.label")}>
      <div className="editor-head">
        <Labeled label={t("relationship.name")}>
          <TextField label={t("relationship.name")} value={relation.name} onCommit={rename} />
        </Labeled>
        <Labeled label={t("relationship.cardinalityPerParent")}>
          <select
            aria-label={t("relationship.cardinality")}
            aria-describedby={notes.length > 0 ? `${id}-notes` : undefined}
            value={relation.childCardinality}
            onChange={(e) => update({ childCardinality: e.target.value as Cardinality })}
          >
            {CARDINALITIES.map((c) => (
              <option key={c} value={c}>
                {t(CARDINALITY_LABELS[c])}
              </option>
            ))}
          </select>
        </Labeled>
        {action(t("relationship.onDelete"), "onDelete")}
        {action(t("relationship.onUpdate"), "onUpdate")}
        <button type="button" className="danger" onClick={() => apply((m) => edit.deleteRelation(m, key))}>
          {t("relationship.delete")}
        </button>
      </div>
      <div className="editor-body">
        {notes.length > 0 && (
          <div className="cardinality-notes" id={`${id}-notes`}>
            {notes.map((note) => (
              <p className="hint" key={note}>
                {t(note)}
              </p>
            ))}
          </div>
        )}
        <table className="grid narrow relation-columns">
          <thead>
            <tr>
              {(["parent", "child"] as const).map((side) => (
                <th key={side}>
                  <Rich
                    text={side === "parent" ? "relationship.parentSide" : "relationship.childSide"}
                    table={
                      <button
                        type="button"
                        aria-label={t("common.goTo", { name: relation[side].table })}
                        onClick={() => props.onGo(relation[side].table)}
                      >
                        {relation[side].table}
                      </button>
                    }
                  />
                </th>
              ))}
              <th className="fixed">{t("term.notNull")}</th>
            </tr>
          </thead>
          <tbody>
            {relation.parent.columns.map((c, i) => {
              const name = relation.child.columns[i] ?? "";
              const column = child.columns.find((x) => x.name === name);
              const shared = others.filter((r) => r.child.columns.includes(name)).map((r) => r.name);
              const about = [
                ...(isKeyColumn(child, column) ? [t("relationship.keyColumn")] : []),
                ...(shared.length > 0 ? [t("relationship.sharedColumn", { names: shared })] : []),
              ];
              const aboutId = `${id}-${i}`;
              return (
                <tr key={c}>
                  <td>{c}</td>
                  <td>{name}</td>
                  <td>
                    <div className="required">
                      <NotNullBox
                        label={t("columns.of.notNull", { column: name })}
                        table={child}
                        column={column}
                        describedBy={about.length > 0 ? aboutId : undefined}
                        onChange={(p) => apply((m) => edit.updateColumn(m, child.name, name, p))}
                      />
                      {about.length > 0 && (
                        <div className="hint" id={aboutId}>
                          {about.map((text) => (
                            <p key={text}>{text}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="hint">
          {t("relationship.parents", { parents: t(CARDINALITY_LABELS[parentCardinality(model, relation)]) })}
        </p>
      </div>
    </section>
  );
}
