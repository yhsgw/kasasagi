// 左上のファイル名のメニュー。開く、別名で保存、最近使ったファイル。
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { visible } from "../../core/compare/safe-text.ts";
import { clearRecent, loadRecent, type Recent } from "../api.ts";
import { openTab, urlOf } from "../tabs.ts";

export function FileMenu(props: {
  /** このタブで開いているモデル。最近使ったファイルには出さない */
  current: string;
  openKey: string;
  onOpen(blocked?: string): void;
  onSaveAs(): void;
  /** back なら、フォーカスをファイル名のボタンに戻す。外を押して閉じたときは、押したところのまま */
  onClose(back: boolean): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<Recent>();
  const [problem, setProblem] = useState<string>();
  const { onClose } = props;
  useEffect(() => {
    const element = menu.current;
    element?.showPopover();
    element?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    // 近道なので、読めなくても、メニューは使える
    loadRecent().then(setFound, () => undefined);
  }, []);
  const recent = found?.recent.filter((r) => r.id !== props.current) ?? [];
  const onKeyDown = (e: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[e.key];
    if (to !== undefined) items[to]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") onClose(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      className="menu"
      ref={menu}
      popover="auto"
      role="menu"
      aria-label="ファイル"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // 外を押すと、ブラウザが閉じる
      onToggle={(e) => {
        if (e.newState === "closed") onClose(false);
      }}
    >
      <button type="button" role="menuitem" onClick={() => props.onOpen()}>
        開く、新しく作る…<kbd>{props.openKey}</kbd>
      </button>
      <button type="button" role="menuitem" onClick={props.onSaveAs}>
        別名で保存…
      </button>
      {found?.any && (
        // biome-ignore lint/a11y/useSemanticElements: メニューの中のまとまり
        <div role="group" aria-label="最近使ったファイル">
          <p aria-hidden="true">最近使ったファイル</p>
          {recent.map((r) => (
            <a
              key={r.id}
              role="menuitem"
              tabIndex={-1}
              href={urlOf(r.id)}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.preventDefault();
                if (openTab(r.id)) onClose(true);
                else props.onOpen(r.id);
              }}
            >
              <bdi>{visible(r.name)}</bdi>
              <small>
                <bdi>{visible(r.folder)}</bdi>
              </small>
            </a>
          ))}
          {recent.length === 0 && <p>今開けるものは、ほかにありません</p>}
          <button
            type="button"
            role="menuitem"
            className="quiet"
            onClick={() =>
              clearRecent().then(
                (now) => {
                  setFound(now);
                  menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
                },
                (e: Error) => setProblem(`一覧を消せませんでした: ${e.message}`),
              )
            }
          >
            一覧を消す
          </button>
        </div>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
