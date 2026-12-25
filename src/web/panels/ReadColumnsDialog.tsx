// SELECT 文から読み取ったカラムを見せ、確かめてから入れる。
import { useState } from "react";
import type { ViewColumn } from "../../core/model.ts";
import type { ColumnPlan } from "../../core/view-columns.ts";
import { Dialog } from "./fields.tsx";

export function ReadColumnsDialog(props: {
  plan: ColumnPlan;
  onAccept(columns: ViewColumn[]): void;
  onClose(): void;
}) {
  const { columns, removed } = props.plan;
  const [names, setNames] = useState(() => columns.map((c) => c.column.name));
  const trimmed = names.map((n) => n.trim());
  const blanks = trimmed.filter((n) => n === "").length;
  const repeated = trimmed.find((n, i) => n !== "" && trimmed.indexOf(n) !== i);
  const problem =
    blanks > 0
      ? `名前の分からないカラムが ${blanks} 個あります。名前を入力してください`
      : repeated !== undefined
        ? `カラム「${repeated}」が重複しています`
        : undefined;
  // はじめに直すところへ、なければ、すぐに入れられるボタンへ移る
  const first = columns.findIndex((c) => c.column.name === "");
  const focus = (e: HTMLElement | null) => e?.setAttribute("autofocus", "");
  return (
    <Dialog title="SELECT 文から読み取ったカラム" onClose={props.onClose} wide>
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
                <th>物理名</th>
                <th>論理名</th>
                <th>型</th>
                <th>今のカラムとの違い</th>
              </tr>
            </thead>
            <tbody>
              {columns.map(({ column, known }, i) => (
                <tr key={i}>
                  <td>
                    <input
                      type="text"
                      ref={i === first ? focus : undefined}
                      aria-label={`${i + 1} 番目のカラムの物理名`}
                      aria-invalid={trimmed[i] === ""}
                      autoComplete="off"
                      spellCheck={false}
                      value={names[i]}
                      onChange={(e) => setNames(names.with(i, e.target.value))}
                    />
                  </td>
                  <td>{column.logicalName}</td>
                  <td>{column.type}</td>
                  <td>{known ? "" : "追加"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {removed.length > 0 && <p className="problem">なくなるカラム: {removed.join("、")}</p>}
        <p className="hint">
          元のテーブルのカラムをそのまま出しているものだけ、型と論理名を入れます。今あるカラムの論理名とコメントは残します。
        </p>
        <div className="actions">
          {problem !== undefined && (
            <span className="problem" role="alert">
              {problem}
            </span>
          )}
          <button
            type="submit"
            className="primary"
            ref={first < 0 ? focus : undefined}
            disabled={problem !== undefined}
          >
            この内容にする
          </button>
        </div>
      </form>
    </Dialog>
  );
}
