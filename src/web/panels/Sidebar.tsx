import { type ReactNode, useMemo, useState } from "react";
import type { Table } from "../../core/model.ts";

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
    <nav className="sidebar" aria-label="テーブル一覧">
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
