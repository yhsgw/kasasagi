// ビューの編集欄。SELECT 文と、そのビューが出力するカラムを並べて直す。
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { placed } from "../../core/issue.ts";
import type { Model, View } from "../../core/model.ts";
import { type ColumnPlan, planColumns } from "../../core/view-columns.ts";
import { sourcesOf, usersOf } from "../../core/views.ts";
import { message, type PlainKey, type Text } from "../../i18n/message.ts";
import { columnItem } from "../row-items.ts";
import { BLANK, useLostRow } from "../rows.ts";
import { Rich, useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { isComposing, Labeled, optional, TextField } from "./fields.tsx";
import { IndexEditor } from "./KeysEditor.tsx";
import { ReadColumnsDialog } from "./ReadColumnsDialog.tsx";
import { StorageEditor } from "./StorageEditor.tsx";

type Tab = "main" | "indexes" | "storage" | "refresh";

function tabsOf(model: Model, view: View): (readonly [Tab, PlainKey])[] {
  const kind = view.materialized ? dialectOf(model).views.materialized : undefined;
  return [
    ["main", "view.main"],
    ...(kind === "postgresql" ? [["indexes", "term.indexes"] as const] : []),
    ...(kind === "bigquery"
      ? ([
          ["storage", "term.storage"],
          ["refresh", "view.refresh"],
        ] as const)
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
  const t = useText();
  const { model, view, attempt } = props;
  const [chosen, setTab] = useState<Tab>("main");
  const tabs = tabsOf(model, view);
  const tab = tabs.some(([id]) => id === chosen) ? chosen : "main";
  const section = useRef<HTMLElement>(null);
  return (
    <section className="editor" aria-label={t("view.label")} ref={section}>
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
        <Labeled label={t("term.physicalName")}>
          <TextField
            label={t("view.physicalName")}
            value={view.name}
            onCommit={(v) => {
              const problem = attempt((m) => edit.renameView(m, view.name, v));
              if (problem === undefined) props.onRenamed(v);
              return problem;
            }}
          />
        </Labeled>
        <Labeled label={t("term.logicalName")}>
          <TextField
            label={t("view.logicalName")}
            value={view.logicalName}
            onCommit={(v) => attempt((m) => edit.updateView(m, view.name, { logicalName: optional(v) }))}
          />
        </Labeled>
        <Labeled label={t("term.comment")}>
          <TextField
            label={t("view.comment")}
            multiline
            value={view.comment}
            onCommit={(v) => attempt((m) => edit.updateView(m, view.name, { comment: optional(v) }))}
          />
        </Labeled>
        <Settings {...props} />
        <button
          type="button"
          className="danger"
          onClick={() =>
            props.remove(message("file.deleted", { what: view.name }), (m) => edit.deleteView(m, view.name))
          }
        >
          {t("view.delete")}
        </button>
      </div>
      {tabs.length > 1 && (
        <div className="tabs" role="tablist">
          {tabs.map(([id, label]) => (
            <button type="button" role="tab" key={id} aria-selected={tab === id} onClick={() => setTab(id)}>
              {t(label)}
            </button>
          ))}
        </div>
      )}
      <div className="editor-body" role={tabs.length > 1 ? "tabpanel" : undefined}>
        {tab === "main" && <Definition {...props} />}
        {tab === "indexes" && (
          <div className="keys">
            <IndexEditor {...props} table={view} />
            <p className="hint">{t("view.uniqueIndexHint")}</p>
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
  const t = useText();
  const { views } = dialectOf(model);
  const update = (patch: edit.ViewPatch) => apply((m) => edit.updateView(m, view.name, patch));
  const { materialized } = view;
  return (
    <>
      {views.materialized && (
        <Labeled label={t("view.kind")}>
          <select
            aria-label={t("view.viewKind")}
            value={materialized ? "materialized" : "plain"}
            onChange={(e) => {
              const on = e.target.value === "materialized";
              const done = message(on ? "view.madeMaterialized" : "view.madePlain", { name: view.name });
              remove(done, (m) => edit.setMaterialized(m, view.name, on));
            }}
          >
            <option value="plain">{t("view.plain")}</option>
            <option value="materialized">{t("term.materializedView")}</option>
          </select>
        </Labeled>
      )}
      {views.security && !materialized && (
        <Labeled label={t("view.security")}>
          <select
            aria-label={t("view.viewSecurity")}
            value={view.security ?? ""}
            onChange={(e) => update({ security: optional(e.target.value) as View["security"] })}
          >
            <option value="">{t("view.definer")}</option>
            <option value="invoker">{t("view.invoker")}</option>
          </select>
        </Labeled>
      )}
      {views.checkOption && !materialized && (
        <Labeled label={t("view.checkOption")}>
          <select
            aria-label={t("view.check")}
            value={view.checkOption ?? ""}
            onChange={(e) => update({ checkOption: optional(e.target.value) as View["checkOption"] })}
          >
            <option value="">{t("view.check.none")}</option>
            <option value="local">{t("view.check.local")}</option>
            <option value="cascaded">{t("view.check.cascaded")}</option>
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
          {t("view.noData")}
        </label>
      )}
    </>
  );
}

/** SELECT 文、カラム、つながり */
function Definition(props: Props) {
  const t = useText();
  const { model, view, attempt } = props;
  const [plan, setPlan] = useState<ColumnPlan>();
  const [problem, setProblem] = useState<Text>();
  const sources = sourcesOf(model, view);
  const users = usersOf(model, view.name);
  const issues = useMemo(
    () =>
      view.sql.length === 0
        ? []
        : dialectOf(model)
            .findIssues(model)
            .filter((i) => i.table === view.name),
    [model, view],
  );

  const read = () => {
    const found = planColumns(model, view);
    if ("problem" in found) setProblem(found.problem);
    else {
      setProblem(undefined);
      setPlan(found);
    }
  };
  const link = (name: string) => (
    <button type="button" key={name} aria-label={t("common.goTo", { name })} onClick={() => props.onGo(name)}>
      {name}
    </button>
  );

  return (
    <div className="definition">
      <div className="sql-side">
        <h3>{t("view.sql")}</h3>
        <TextField
          label={t("view.sql")}
          code
          value={view.sql.join("\n")}
          placeholder={"SELECT …\nFROM …"}
          onCommit={(v) => attempt((m) => edit.setViewSql(m, view.name, v))}
        />
        {issues.length > 0 && (
          <ul className="issues" aria-label={t("view.issues")}>
            {issues.map((i) => (
              <li key={i.severity + t.say(placed(i.path, i.text))}>
                <b className={i.severity}>{t(i.severity === "error" ? "common.error" : "common.warning")}</b>
                {t.say(placed(i.path.slice(1), i.text))}
              </li>
            ))}
          </ul>
        )}
        {sources.length > 0 && (
          <p className="links">
            <Rich text="view.sources" views={sources.map(link)} />
          </p>
        )}
        {users.length > 0 && (
          <p className="links">
            <Rich text="view.users" views={users.map(({ name }) => link(name))} />
          </p>
        )}
      </div>
      <div className="columns-side">
        <div className="side-head">
          <h3>{t("term.columns")}</h3>
          <button type="button" onClick={read}>
            {t("view.readColumns")}
          </button>
        </div>
        {problem !== undefined && (
          <p className="problem" role="alert">
            {t.say(problem)}
          </p>
        )}
        <ViewColumns {...props} />
      </div>
      {plan && (
        <ReadColumnsDialog
          plan={plan}
          onAccept={(columns) => {
            setPlan(undefined);
            props.remove(message("view.columnsReplaced", { name: view.name }), (m) =>
              edit.setViewColumns(m, view.name, columns),
            );
          }}
          onClose={() => setPlan(undefined)}
        />
      )}
    </div>
  );
}

/** カラムの表。型は表示だけに使い、DDL には書かない */
function ViewColumns({ model, view, apply, attempt, remove }: Props) {
  const t = useText();
  const id = useId();
  const body = useRef<HTMLTableSectionElement>(null);
  const count = view.columns.length;
  useLostRow(body, BLANK);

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
          <th>{t("term.physicalName")}</th>
          <th>{t("term.logicalName")}</th>
          <th title={t("view.displayTypeHint")}>{t("view.displayType")}</th>
          <th>{t("term.comment")}</th>
          <th>{t("term.actions")}</th>
        </tr>
      </thead>
      <tbody ref={body} onKeyDown={onKeyDown}>
        {view.columns.map((c, i) => {
          const update = (patch: Parameters<typeof edit.updateViewColumn>[3]) =>
            attempt((m) => edit.updateViewColumn(m, view.name, c.name, patch));
          const move = (by: number) =>
            apply((m) => edit.moveViewColumn(m, view.name, c.name, by), `move ${view.name} ${c.name}`);
          const item = columnItem(model, view.name, c.name);
          return (
            <tr key={item} data-column={c.name}>
              <td>
                <TextField
                  cell="name"
                  label={t("columns.of.physicalName", { column: c.name })}
                  item={`${item} name`}
                  value={c.name}
                  onCommit={(v) => attempt((m) => edit.renameViewColumn(m, view.name, c.name, v))}
                />
              </td>
              <td>
                <TextField
                  cell="logicalName"
                  label={t("columns.of.logicalName", { column: c.name })}
                  item={`${item} logicalName`}
                  value={c.logicalName}
                  onCommit={(v) => update({ logicalName: optional(v) })}
                />
              </td>
              <td>
                <TextField
                  cell="type"
                  label={t("columns.of.type", { column: c.name })}
                  item={`${item} type`}
                  value={c.type}
                  onCommit={(v) => update({ type: optional(v) })}
                />
              </td>
              <td>
                <TextField
                  label={t("columns.of.comment", { column: c.name })}
                  multiline
                  item={`${item} comment`}
                  value={c.comment}
                  onCommit={(v) => update({ comment: optional(v) })}
                />
              </td>
              <td className="buttons">
                <button
                  type="button"
                  aria-label={t("columns.up", { column: c.name })}
                  disabled={i === 0}
                  onClick={() => move(-1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={t("columns.down", { column: c.name })}
                  disabled={i === count - 1}
                  onClick={() => move(1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="danger"
                  aria-label={t("columns.delete", { column: c.name })}
                  onClick={() =>
                    remove(message("file.deleted", { what: `${view.name}.${c.name}` }), (m) =>
                      edit.deleteViewColumn(m, view.name, c.name),
                    )
                  }
                >
                  {t("common.delete")}
                </button>
              </td>
            </tr>
          );
        })}
        <tr key={id}>
          <td>
            <TextField
              cell="name"
              item={`${id} new`}
              label={t("columns.new.physicalName")}
              value=""
              placeholder={t("columns.add")}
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
  const t = useText();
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
        {t("view.autoRefresh")}
      </label>
      {minutes(t("view.refreshMinutes"), "refreshMinutes", "30")}
      {minutes(t("view.staleness"), "stalenessMinutes", t("view.noLimit"))}
      <label className="check">
        <input
          type="checkbox"
          checked={view.nonIncremental === true}
          onChange={(e) =>
            apply((m) => edit.updateView(m, view.name, { nonIncremental: e.target.checked || undefined }))
          }
        />
        {t("view.nonIncremental")}
      </label>
    </div>
  );
}
