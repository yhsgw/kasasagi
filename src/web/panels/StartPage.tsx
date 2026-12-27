// モデルを 1 つに決めずに起動したときの画面。編集はまだないので、選んだモデルを同じタブで開く。
import { useEffect } from "react";
import type { Start } from "../api.ts";
import { nameTab } from "../tabs.ts";
import { ModelPicker } from "./ModelPicker.tsx";

export function StartPage({ start }: { start: Start }) {
  useEffect(() => {
    document.title = "モデルを開く - kasasagi";
    nameTab(undefined);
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
      <ModelPicker start={start} from={start.given.length > 0 ? null : start.folder} />
    </main>
  );
}
