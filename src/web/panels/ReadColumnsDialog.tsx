// SELECT 文から読み取ったカラムを見せ、確かめてから入れる。
import { useState } from "react";
import type { ViewColumn } from "../../core/model.ts";
import type { ColumnPlan } from "../../core/view-columns.ts";
import { message } from "../../i18n/message.ts";
import { useText } from "../text.tsx";
import { Dialog } from "./fields.tsx";

export function ReadColumnsDialog(props: {
  plan: ColumnPlan;
  onAccept(columns: ViewColumn[]): void;
  onClose(): void;
}) {
  const t = useText();
  const { columns, removed } = props.plan;
  const [names, setNames] = useState(() => columns.map((c) => c.column.name));
  const trimmed = names.map((n) => n.trim());
  const blanks = trimmed.filter((n) => n === "").length;
  const repeated = trimmed.find((n, i) => n !== "" && trimmed.indexOf(n) !== i);
  const problem =
    blanks > 0
      ? message("read.blank", { count: blanks })
      : repeated !== undefined
        ? message("read.repeated", { column: repeated })
        : undefined;
  // はじめに直すところへ、なければ、すぐに入れられるボタンへ移る
  const first = columns.findIndex((c) => c.column.name === "");
  const focus = (e: HTMLElement | null) => e?.setAttribute("autofocus", "");
  return (
    <Dialog title={t("read.title")} onClose={props.onClose} wide>
      <form
        className="read-columns"
        onSubmit={(e) => {
          e.preventDefault();
          if (problem !== undefined) return;
          props.onAccept(columns.map(({ column }, i) => ({ ...column, name: trimmed[i] as string })));
        }}
      >
        <div className="read-list">
          <table className="grid">
            <thead>
              <tr>
                <th>{t("term.physicalName")}</th>
                <th>{t("term.logicalName")}</th>
                <th>{t("term.type")}</th>
                <th>{t("read.change")}</th>
              </tr>
            </thead>
            <tbody>
              {columns.map(({ column, known }, i) => (
                <tr key={i}>
                  <td>
                    <input
                      type="text"
                      ref={i === first ? focus : undefined}
                      aria-label={t("read.physicalNameAt", { place: i + 1 })}
                      aria-invalid={trimmed[i] === ""}
                      autoComplete="off"
                      spellCheck={false}
                      value={names[i]}
                      onChange={(e) => setNames(names.with(i, e.target.value))}
                    />
                  </td>
                  <td>{column.logicalName}</td>
                  <td>{column.type}</td>
                  <td>{known ? "" : t("read.added")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {removed.length > 0 && <p className="problem">{t("read.removed", { columns: removed })}</p>}
        <p className="hint">{t("read.hint")}</p>
        <div className="actions">
          {problem !== undefined && (
            <span className="problem" role="alert">
              {t.say(problem)}
            </span>
          )}
          <button
            type="submit"
            className="primary"
            ref={first < 0 ? focus : undefined}
            disabled={problem !== undefined}
          >
            {t("read.accept")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
