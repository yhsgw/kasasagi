// 名前とコメントから、テーブルとカラムを探して移る。
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Model } from "../../core/model.ts";
import { buildIndex, type Hit, search } from "../../core/search.ts";
import { Dialog, isComposing } from "./fields.tsx";

export function SearchDialog(props: {
  model: Model;
  /** 最近見たテーブル。新しい順 */
  recent: readonly string[];
  onPick(hit: Hit): void;
  /** 見つからない名前で、テーブルを追加する */
  onAdd(name: string): void;
  onClose(): void;
}) {
  const { model, recent } = props;
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const index = useMemo(() => buildIndex(model), [model]);
  const hits = useMemo(() => search(index, query, recent), [index, query, recent]);
  const newName = hits.length === 0 ? query.trim() : "";

  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const pick = (i: number) => {
    const hit = hits[i];
    if (hit) props.onPick(hit);
    else if (newName !== "") props.onAdd(newName);
  };

  return (
    <Dialog title="テーブルとカラムを探す" onClose={props.onClose}>
      <input
        // showModal は autofocus の付いた要素にフォーカスを置く
        ref={(e) => e?.setAttribute("autofocus", "")}
        type="text"
        className="search-box"
        role="combobox"
        aria-label="テーブルとカラムを探す"
        aria-expanded="true"
        aria-controls={id}
        aria-activedescendant={hits.length > 0 || newName !== "" ? `${id}-${at}` : undefined}
        placeholder="物理名、論理名、コメント(空白で区切ると絞り込み)"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (isComposing(e)) return;
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (step !== 0 && hits.length > 0) setAt((at + step + hits.length) % hits.length);
          else if (e.key === "Enter") pick(at);
          else return;
          e.preventDefault();
        }}
      />
      {newName !== "" && <p className="hint">見つかりません</p>}
      <div className="search-hits" id={id} role="listbox" aria-label="候補" ref={list}>
        {hits.map((hit, i) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: キーの操作は、入力欄で受ける
          <div
            key={`${hit.table}\n${hit.column ?? ""}`}
            id={`${id}-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === at}
            onClick={() => pick(i)}
          >
            <span>
              {hit.column === undefined ? hit.table : `${hit.table}.${hit.column}`}
              {hit.logicalName !== undefined && <small>{hit.logicalName}</small>}
            </span>
            <small>
              {[hit.view ?? "テーブル", hit.column !== undefined && "カラム"].filter(Boolean).join("の")}
            </small>
          </div>
        ))}
        {newName !== "" && (
          // biome-ignore lint/a11y/useKeyWithClickEvents: キーの操作は、入力欄で受ける
          <div id={`${id}-0`} role="option" tabIndex={-1} aria-selected onClick={() => pick(0)}>
            「{newName}」という名前でテーブルを追加
          </div>
        )}
      </div>
    </Dialog>
  );
}
