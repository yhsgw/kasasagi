// 編集中に、ほかのモデルを開くか、新しく作る。別のタブで開くので、このタブの編集は残る。
import { useEffect, useState } from "react";
import { createModel, loadStart, type Start } from "../api.ts";
import { openTab, openTabAfter, urlOf } from "../tabs.ts";
import type { Doc } from "../useDocument.ts";
import { Dialog } from "./fields.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

export const folderOf = (place: string): string => place.slice(0, place.lastIndexOf("/")) || "/";

/** 起動のときに渡されたもの。読めなければ、理由を返す */
export function useStart(): { start?: Start; problem?: string } {
  const [state, setState] = useState<{ start?: Start; problem?: string }>({});
  useEffect(() => {
    loadStart().then(
      (start) => setState({ start }),
      (e: Error) => setState({ problem: e.message }),
    );
  }, []);
  return state;
}

export const Problem = ({ text }: { text: string | undefined }) =>
  text === undefined ? null : (
    <p className="problem" role="alert">
      {text}
    </p>
  );

/** ブラウザが新しいタブを止めたときの、代わりのリンク */
export function Blocked({ id, onOpened }: { id: string; onOpened(): void }) {
  return (
    <p className="problem" role="alert">
      ブラウザが、新しいタブを止めました。
      <a href={urlOf(id)} target="_blank" rel="noreferrer" onClick={onOpened}>
        ここを押して開いてください
      </a>
    </p>
  );
}

export function OpenDialog(props: {
  current: Doc;
  /** ほかのところで、すでに止められたモデル */
  blocked?: string | undefined;
  onClose(): void;
}) {
  const { current, onClose } = props;
  const { start, problem } = useStart();
  const [blocked, setBlocked] = useState(props.blocked);
  return (
    <Dialog title="モデルを開く" onClose={onClose}>
      <p className="hint">選んだモデルは、別のタブで開きます。このタブの編集は残ります。</p>
      <Problem text={problem} />
      {blocked !== undefined && <Blocked id={blocked} onOpened={onClose} />}
      {start && (
        <ModelPicker
          start={start}
          from={folderOf(current.place)}
          current={current.id}
          onPick={(id) => {
            if (id === current.id || openTab(id)) onClose();
            else setBlocked(id);
          }}
          naming={{
            label: "新しいモデルの名前",
            button: "ここに作る",
            onName: async (folder, name) => {
              const made = await openTabAfter(async () => (await createModel(folder, name)).id);
              if (made.blocked) setBlocked(made.id);
              else onClose();
            },
          }}
        />
      )}
    </Dialog>
  );
}
