// モデルを 1 つに決めずに起動したときの画面。編集はまだないので、選んだモデルを同じタブで開く。
import { useEffect, useLayoutEffect, useState } from "react";
import { visible } from "../../core/compare/safe-text.ts";
import { type Message, message } from "../../i18n/message.ts";
import { clearRecent, createModel, loadRecent, type Recent, type Start } from "../api.ts";
import { nameTab, urlOf } from "../tabs.ts";
import { LanguageSelect, reasonOf, useText } from "../text.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { Problem } from "./OpenDialog.tsx";
import { UnsavedList } from "./UnsavedList.tsx";

export function StartPage({ start }: { start: Start }) {
  const t = useText();
  const [found, setFound] = useState<Recent>();
  const [problem, setProblem] = useState<Message>();
  useEffect(() => {
    document.title = `${t("open.title")} - kasasagi`;
  }, [t]);
  useEffect(() => {
    nameTab(undefined);
    loadRecent().then(setFound, () => undefined);
  }, []);
  // 画面に出た時点で受け付ける。描画のあとに回すと、その間のキーをブラウザが扱う
  useLayoutEffect(() => {
    // ブラウザに任せると、選んだファイルをこのタブで開いてしまう
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "o") e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <main className="message start">
      <h1>{t("open.title")}</h1>
      <ModelPicker
        start={start}
        from={start.given.length > 0 ? null : start.folder}
        naming={{
          label: t("open.newName"),
          button: t("open.createHere"),
          onName: async (folder, name) => location.assign(urlOf((await createModel(folder, name)).id)),
        }}
      >
        <UnsavedList />
        {found?.any && (
          <section aria-label={t("open.recent")}>
            <div className="place">
              <h3>{t("open.recent")}</h3>
              <button
                type="button"
                onClick={() =>
                  clearRecent().then(setFound, (e) =>
                    setProblem(message("open.clearFailed", { reason: reasonOf(e) })),
                  )
                }
              >
                {t("open.clearRecent")}
              </button>
            </div>
            <Problem text={problem} />
            {found.recent.length === 0 && <p className="hint">{t("open.noRecent")}</p>}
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
      <LanguageSelect />
    </main>
  );
}
