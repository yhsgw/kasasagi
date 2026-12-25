// ビューの編集欄。SELECT 文と、そのビューが出力するカラムを並べて直す。
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import type { Model, View } from "../../core/model.ts";
import { type ColumnPlan, planColumns } from "../../core/view-columns.ts";
import { sourcesOf, usersOf } from "../../core/views.ts";
import type { Editing } from "../useDocument.ts";
import { isComposing, Labeled, optional, TextField } from "./fields.tsx";
import { IndexEditor } from "./KeysEditor.tsx";
import { ReadColumnsDialog } from "./ReadColumnsDialog.tsx";
import { StorageEditor } from "./StorageEditor.tsx";

type Tab = "main" | "indexes" | "storage" | "refresh";

function tabsOf(model: Model, view: View): [Tab, string][] {
  const kind = view.materialized ? dialectOf(model).views.materialized : undefined;
  return [
    ["main", "SELECT 文とカラム"],
    ...(kind === "postgresql" ? [["indexes", "インデックス"] as [Tab, string]] : []),
    ...(kind === "bigquery"
      ? ([
          ["storage", "パーティション・クラスタリング"],
          ["refresh", "データの更新"],
        ] as [Tab, string][])
      : []),
  ];
}

type Props = Editing & {
  model: Model;
  view: View;
  onRenamed(name: string): void;
  /** ほかのテーブルかビューへ移る */
  onGo(name: string): void;
};

export function ViewEditor(props: Props) {
  const { model, view, attempt } = props;
  const [chosen, setTab] = useState<Tab>("main");
  const tabs = tabsOf(model, view);
  const tab = tabs.some(([id]) => id === chosen) ? chosen : "main";
  const section = useRef<HTMLElement>(null);
  return (
    <section className="editor" aria-label="ビューの編集" ref={section}>
      <div
        className="editor-head"
        role="none"
        onKeyDown={(e) => {
          if (e.key !== "Enter" || isComposing(e) || !(e.target instanceof HTMLInputElement)) return;
          if (e.target.type !== "text") return;
          e.preventDefault();
          section.current?.querySelector<HTMLElement>("textarea.sql")?.focus();
        }}
      >
        <Labeled label="物理名">
          <TextField
            label="ビューの物理名"
            value={view.name}
            onCommit={(v) => {
              const problem = attempt((m) => edit.renameView(m, view.name, v));
              if (problem === undefined) props.onRenamed(v);
              return problem;
            }}
          />
        </Labeled>
        <Labeled label="論理名">
          <TextField
            label="ビューの論理名"
            value={view.logicalName}
            onCommit={(v) => attempt((m) => edit.updateView(m, view.name, { logicalName: optional(v) }))}
          />
        </Labeled>
        <Labeled label="コメント">
          <TextField
            label="ビューのコメント"
            multiline
            value={view.comment}
            onCommit={(v) => attempt((m) => edit.updateView(m, view.name, { comment: optional(v) }))}
          />
        </Labeled>
        <Settings {...props} />
        <button
          type="button"
          className="danger"
          onClick={() => props.remove(view.name, (m) => edit.deleteView(m, view.name))}
        >
          ビューを削除
        </button>
      </div>
      {tabs.length > 1 && (
        <div className="tabs" role="tablist">
          {tabs.map(([id, label]) => (
            <button type="button" role="tab" key={id} aria-selected={tab === id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="editor-body" role={tabs.length > 1 ? "tabpanel" : undefined}>
        {tab === "main" && <Definition {...props} />}
        {tab === "indexes" && (
          <div className="keys">
            <IndexEditor {...props} table={view} />
            <p className="hint">
              ユニークインデックスがあると、読み取りを止めずに更新できます(REFRESH MATERIALIZED VIEW
              CONCURRENTLY)。
            </p>
          </div>
        )}
        {tab === "storage" && <StorageEditor {...props} table={view} />}
        {tab === "refresh" && <Refresh {...props} />}
      </div>
    </section>
  );
}

/** 種類と、DB が持つ指定 */
function Settings({ model, view, apply, remove }: Props) {
  const { views } = dialectOf(model);
  const update = (patch: edit.ViewPatch) => apply((m) => edit.updateView(m, view.name, patch));
  const { materialized } = view;
  return (
    <>
      {views.materialized && (
        <Labeled label="種類">
          <select
            aria-label="ビューの種類"
            value={materialized ? "materialized" : "plain"}
            onChange={(e) => {
              const on = e.target.value === "materialized";
              const kind = on ? "マテリアライズドビュー" : "普通のビュー";
              remove(view.name, (m) => edit.setMaterialized(m, view.name, on), `を${kind}に変えました`);
            }}
          >
            <option value="plain">普通のビュー</option>
            <option value="materialized">マテリアライズドビュー</option>
          </select>
        </Labeled>
      )}
      {views.security && !materialized && (
        <Labeled label="権限">
          <select
            aria-label="ビューの権限"
            value={view.security ?? ""}
            onChange={(e) => update({ security: optional(e.target.value) as View["security"] })}
          >
            <option value="">作った人の権限で読む</option>
            <option value="invoker">使う人の権限で読む</option>
          </select>
        </Labeled>
      )}
      {views.checkOption && !materialized && (
        <Labeled label="更新の検査(WITH CHECK OPTION)">
          <select
            aria-label="更新の検査"
            value={view.checkOption ?? ""}
            onChange={(e) => update({ checkOption: optional(e.target.value) as View["checkOption"] })}
          >
            <option value="">しない</option>
            <option value="local">このビューの条件だけ(LOCAL)</option>
            <option value="cascaded">元のビューの条件も(CASCADED)</option>
          </select>
        </Labeled>
      )}
      {materialized && views.materialized === "postgresql" && (
        <label className="check">
          <input
            type="checkbox"
            checked={view.noData === true}
            onChange={(e) => update({ noData: e.target.checked || undefined })}
          />
          中身を入れずに作る(WITH NO DATA)
        </label>
      )}
    </>
  );
}

/** SELECT 文、カラム、つながり */
function Definition(props: Props) {
  const { model, view, attempt } = props;
  const [plan, setPlan] = useState<ColumnPlan>();
  const [problem, setProblem] = useState("");
  const sources = sourcesOf(model, view);
  const users = usersOf(model, view.name);
  const issues = useMemo(
    () =>
      view.sql.length === 0
        ? []
        : dialectOf(model)
            .checkDesign(model)
            .filter((i) => i.table === view.name),
    [model, view],
  );

  const read = () => {
    const found = planColumns(model, view);
    if ("problem" in found) setProblem(found.problem);
    else {
      setProblem("");
      setPlan(found);
    }
  };
  const link = (name: string) => (
    <button type="button" key={name} aria-label={`${name} へ移る`} onClick={() => props.onGo(name)}>
      {name}
    </button>
  );

  return (
    <div className="definition">
      <div className="sql-side">
        <h3>SELECT 文</h3>
        <TextField
          label="SELECT 文"
          code
          value={view.sql.join("\n")}
          placeholder={"SELECT …\nFROM …"}
          onCommit={(v) => attempt((m) => edit.setViewSql(m, view.name, v))}
        />
        {issues.length > 0 && (
          <ul className="issues" aria-label="このビューの指摘">
            {issues.map((i) => (
              <li key={i.severity + i.message}>
                <b className={i.severity}>{i.severity === "error" ? "エラー" : "注意"}</b>
                {i.message.replace(`${view.name}: `, "")}
              </li>
            ))}
          </ul>
        )}
        {sources.length > 0 && <p className="links">元になるもの: {sources.map(link)}</p>}
        {users.length > 0 && (
          <p className="links">このビューを使うビュー: {users.map(({ name }) => link(name))}</p>
        )}
      </div>
      <div className="columns-side">
        <div className="side-head">
          <h3>カラム</h3>
          <button type="button" onClick={read}>
            SELECT 文から読み取る
          </button>
        </div>
        {problem !== "" && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <ViewColumns {...props} />
      </div>
      {plan && (
        <ReadColumnsDialog
          plan={plan}
          onAccept={(columns) => {
            setPlan(undefined);
            props.remove(
              view.name,
              (m) => edit.setViewColumns(m, view.name, columns),
              "のカラムを入れ替えました",
            );
          }}
          onClose={() => setPlan(undefined)}
        />
      )}
    </div>
  );
}

/** カラムの表。型は表示だけに使い、DDL には書かない */
function ViewColumns({ view, apply, attempt, remove }: Omit<Props, "model">) {
  const body = useRef<HTMLTableSectionElement>(null);
  const count = view.columns.length;

  /** Enter と ↑↓ で、同じ列の上か下の行へ移る */
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const field = e.target;
    if (isComposing(e) || !(field instanceof HTMLInputElement) || e.altKey || e.ctrlKey || e.metaKey) return;
    const enter = e.key === "Enter";
    const step = enter ? (e.shiftKey ? -1 : 1) : e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (step === 0 || (!enter && field.dataset.unfinished === "true")) return;
    e.preventDefault();
    const row = (field.closest("tr")?.sectionRowIndex ?? 0) + step;
    // 空の行で名前を打って Enter を押すと、その下に新しい空の行ができる。描いたあとで移る
    requestAnimationFrame(() => {
      const cell = body.current?.rows[row]?.querySelector<HTMLInputElement>(
        `[data-cell="${row >= count ? "name" : field.dataset.cell}"]`,
      );
      cell?.focus();
      cell?.select();
    });
  };

  const add = (name: string) =>
    attempt((m) => {
      const added = edit.addViewColumn(m, view.name);
      const temporary = edit.findView(added, view.name).columns.at(-1)?.name ?? "";
      return edit.renameViewColumn(added, view.name, temporary, name);
    });

  return (
    <table className="grid">
      <thead>
        <tr>
          <th>物理名</th>
          <th>論理名</th>
          <th title="表示だけに使います。DDL には書きません">型(表示用)</th>
          <th>コメント</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody ref={body} onKeyDown={onKeyDown}>
        {view.columns.map((c, i) => {
          const update = (patch: Parameters<typeof edit.updateViewColumn>[3]) =>
            attempt((m) => edit.updateViewColumn(m, view.name, c.name, patch));
          const move = (by: number) =>
            apply((m) => edit.moveViewColumn(m, view.name, c.name, by), `move ${view.name} ${c.name}`);
          return (
            // 改名しても入力欄を作り直さないよう、位置をキーにする
            <tr key={i} data-column={c.name}>
              <td>
                <TextField
                  cell="name"
                  label={`${c.name} の物理名`}
                  value={c.name}
                  onCommit={(v) => attempt((m) => edit.renameViewColumn(m, view.name, c.name, v))}
                />
              </td>
              <td>
                <TextField
                  cell="logicalName"
                  label={`${c.name} の論理名`}
                  value={c.logicalName}
                  onCommit={(v) => update({ logicalName: optional(v) })}
                />
              </td>
              <td>
                <TextField
                  cell="type"
                  label={`${c.name} の型`}
                  value={c.type}
                  onCommit={(v) => update({ type: optional(v) })}
                />
              </td>
              <td>
                <TextField
                  label={`${c.name} のコメント`}
                  multiline
                  value={c.comment}
                  onCommit={(v) => update({ comment: optional(v) })}
                />
              </td>
              <td className="buttons">
                <button
                  type="button"
                  aria-label={`${c.name} の行を上へ`}
                  disabled={i === 0}
                  onClick={() => move(-1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`${c.name} の行を下へ`}
                  disabled={i === count - 1}
                  onClick={() => move(1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="danger"
                  aria-label={`${c.name} の行を削除`}
                  onClick={() =>
                    remove(`${view.name}.${c.name}`, (m) => edit.deleteViewColumn(m, view.name, c.name))
                  }
                >
                  削除
                </button>
              </td>
            </tr>
          );
        })}
        <tr key={count}>
          <td>
            <TextField
              cell="name"
              label="新しいカラムの物理名"
              value=""
              placeholder="カラムを追加"
              onCommit={add}
            />
          </td>
          <td colSpan={4} />
        </tr>
      </tbody>
    </table>
  );
}

/** BigQuery のマテリアライズドビューの、データを新しくする決まり */
function Refresh({ view, attempt, apply }: Props) {
  const minutes = (label: string, field: "refreshMinutes" | "stalenessMinutes", placeholder: string) => (
    <Labeled label={label}>
      <TextField
        label={label}
        value={view[field] === undefined ? "" : String(view[field])}
        placeholder={placeholder}
        onCommit={(v) => {
          const text = optional(v)?.normalize("NFKC").trim();
          return attempt((m) =>
            edit.updateView(m, view.name, { [field]: text === undefined ? undefined : Number(text) }),
          );
        }}
      />
    </Labeled>
  );
  return (
    <div className="refresh">
      <label className="check">
        <input
          type="checkbox"
          checked={view.autoRefresh !== false}
          onChange={(e) =>
            apply((m) => edit.updateView(m, view.name, { autoRefresh: e.target.checked ? undefined : false }))
          }
        />
        元のテーブルが変わったら、自動で更新する
      </label>
      {minutes("更新の間隔(分)", "refreshMinutes", "30")}
      {minutes("許す古さ(分)", "stalenessMinutes", "決めない")}
      <label className="check">
        <input
          type="checkbox"
          checked={view.nonIncremental === true}
          onChange={(e) =>
            apply((m) => edit.updateView(m, view.name, { nonIncremental: e.target.checked || undefined }))
          }
        />
        差分だけでは更新できない SELECT 文を許す(「許す古さ」も必要です)
      </label>
    </div>
  );
}
