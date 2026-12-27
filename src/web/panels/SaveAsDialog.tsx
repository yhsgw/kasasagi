// 別名で保存。新しいファイルに書いて、別のタブで開く。このタブの扱うファイルと編集は変えない。
import { useState } from "react";
import type { Model } from "../../core/model.ts";
import { saveNew } from "../api.ts";
import { openTabAfter } from "../tabs.ts";
import type { Doc } from "../useDocument.ts";
import { Dialog } from "./fields.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { Blocked, folderOf, Problem, useStart } from "./OpenDialog.tsx";

export function SaveAsDialog(props: {
  title: string;
  hint: string;
  /** 保存する内容 */
  model: Model;
  initial: string;
  current: Doc;
  onSaved(fileName: string): void;
  onClose(): void;
}) {
  const { current, model, onClose, onSaved } = props;
  const { start, problem } = useStart();
  /** 保存はできたが、ブラウザが新しいタブを止めたモデル */
  const [blocked, setBlocked] = useState<{ id: string; fileName: string }>();
  return (
    <Dialog title={props.title} onClose={onClose}>
      {blocked ? (
        <>
          <p>{blocked.fileName} に保存しました。</p>
          <Blocked id={blocked.id} onOpened={onClose} />
        </>
      ) : (
        <>
          <p className="hint">{props.hint}</p>
          <Problem text={problem} />
          {start && (
            <ModelPicker
              start={start}
              from={folderOf(current.place)}
              naming={{
                saving: true,
                label: "新しいファイルの名前",
                button: "ここに保存して開く",
                initial: props.initial,
                onName: async (folder, name) => {
                  let fileName = "";
                  const opened = await openTabAfter(async () => {
                    const made = await saveNew(folder, name, model);
                    fileName = made.fileName;
                    return made.id;
                  });
                  onSaved(fileName);
                  if (opened.blocked) setBlocked({ id: opened.id, fileName });
                  else onClose();
                },
              }}
            />
          )}
        </>
      )}
    </Dialog>
  );
}
