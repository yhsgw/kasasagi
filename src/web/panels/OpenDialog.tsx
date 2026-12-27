// 編集中に、ほかのモデルを開く。別のタブで開くので、このタブの編集は残る。
import { useEffect, useState } from "react";
import { loadStart, type Start } from "../api.ts";
import { openTab, urlOf } from "../tabs.ts";
import type { Doc } from "../useDocument.ts";
import { Dialog } from "./fields.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

export function OpenDialog({ current, onClose }: { current: Doc; onClose(): void }) {
  const [start, setStart] = useState<Start>();
  const [problem, setProblem] = useState<string>();
  /** ブラウザが新しいタブを止めたモデル */
  const [blocked, setBlocked] = useState<string>();
  useEffect(() => {
    loadStart().then(setStart, (e: Error) => setProblem(e.message));
  }, []);
  return (
    <Dialog title="モデルを開く" onClose={onClose}>
      <p className="hint">選んだモデルは、別のタブで開きます。このタブの編集は残ります。</p>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {blocked && (
        <p className="problem" role="alert">
          ブラウザが、新しいタブを止めました。
          <a href={urlOf(blocked)} target="_blank" rel="noreferrer" onClick={onClose}>
            ここを押して開いてください
          </a>
        </p>
      )}
      {start && (
        <ModelPicker
          start={start}
          from={current.place.slice(0, current.place.lastIndexOf("/")) || "/"}
          current={current.id}
          onPick={(id) => {
            if (id === current.id || openTab(id)) onClose();
            else setBlocked(id);
          }}
        />
      )}
    </Dialog>
  );
}
