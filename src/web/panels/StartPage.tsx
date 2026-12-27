// モデルを 1 つに決めずに起動したときの画面。編集はまだないので、選んだモデルを同じタブで開く。
import { useEffect, useState } from "react";
import { visible } from "../../core/compare/safe-text.ts";
import { clearRecent, createModel, loadRecent, type Recent, type Start } from "../api.ts";
import { nameTab, urlOf } from "../tabs.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { Problem } from "./OpenDialog.tsx";

export function StartPage({ start }: { start: Start }) {
  const [found, setFound] = useState<Recent>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    document.title = "モデルを開く - kasasagi";
    nameTab(undefined);
    loadRecent().then(setFound, () => undefined);
    // ブラウザに任せると、選んだファイルをこのタブで開いてしまう
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "o") e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <main className="message start">
      <h1>モデルを開く</h1>
      <ModelPicker
        start={start}
        from={start.given.length > 0 ? null : start.folder}
        naming={{
          label: "新しいモデルの名前",
          button: "ここに作る",
          onName: async (folder, name) => location.assign(urlOf((await createModel(folder, name)).id)),
        }}
      >
        {found?.any && (
          <section aria-label="最近使ったファイル">
            <div className="place">
              <h3>最近使ったファイル</h3>
              <button
                type="button"
                onClick={() =>
                  clearRecent().then(setFound, (e: Error) =>
                    setProblem(`一覧を消せませんでした: ${e.message}`),
                  )
                }
              >
                一覧を消す
              </button>
            </div>
            <Problem text={problem} />
            {found.recent.length === 0 && <p className="hint">今開けるものはありません。</p>}
            <ul>
              {found.recent.map((r) => (
                <li key={r.id}>
                  <a href={urlOf(r.id)} data-item={r.id}>
                    <bdi>{visible(r.name)}</bdi>
                    <small>
                      <bdi>{visible(r.folder)}</bdi>
                    </small>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </ModelPicker>
    </main>
  );
}
