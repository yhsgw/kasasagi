import { type ReactNode, useMemo, useState } from "react";
import type { Table } from "../../core/model.ts";
import { isComposing } from "./fields.tsx";

export function Sidebar(props: {
  tables: readonly Table[];
  selected: readonly string[];
  onPick(name: string): void;
  onAdd(): void;
  /** 一覧の下に置くもの */
  children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const label = (t: Table) => t.logicalName ?? t.name;
    return props.tables
      .filter((t) => q === "" || `${t.name}\n${t.logicalName ?? ""}`.toLowerCase().includes(q))
      .sort((a, b) => label(a).localeCompare(label(b), "ja"));
  }, [props.tables, query]);

  return (
    <nav
      className="sidebar"
      aria-label="テーブル一覧"
      onKeyDown={(e) => {
        if (isComposing(e) || e.altKey || e.ctrlKey || e.metaKey) return;
        const items = [...e.currentTarget.querySelectorAll<HTMLElement>("ul button")];
        const input = e.target instanceof HTMLInputElement;
        const at = input ? -1 : items.indexOf(e.target as HTMLElement);
        if (!input && at < 0) return;
        if (e.key === "Enter" && input) items[0]?.click();
        else if (e.key === "ArrowDown") items[at + 1]?.focus();
        else if (e.key === "ArrowUp" && at === 0) e.currentTarget.querySelector("input")?.focus();
        else if (e.key === "ArrowUp" && at > 0) items[at - 1]?.focus();
        else return;
        e.preventDefault();
      }}
    >
      <div className="sidebar-head">
        <button type="button" className="primary" onClick={props.onAdd}>
          テーブルを追加
        </button>
        <input
          type="search"
          aria-label="テーブルを探す"
          placeholder="名前で絞り込む"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <ul>
        {shown.map((t) => (
          <li key={t.name}>
            <button
              type="button"
              className={props.selected.includes(t.name) ? "current" : ""}
              onClick={() => props.onPick(t.name)}
            >
              <span>{t.logicalName ?? t.name}</span>
              {t.logicalName !== undefined && <small>{t.name}</small>}
            </button>
          </li>
        ))}
      </ul>
      {props.tables.length > 0 && shown.length === 0 && <p className="hint">見つかりません</p>}
      {props.children}
    </nav>
  );
}
