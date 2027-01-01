// 別名で保存。新しいファイルに書いて、別のタブで開く。このタブの扱うファイルと編集は変えない。
import { useState } from "react";
import type { Model } from "../../core/model.ts";
import { saveNew } from "../api.ts";
import { useIsOpen } from "../seen.ts";
import { openTabAfter } from "../tabs.ts";
import { useText } from "../text.tsx";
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
  const t = useText();
  /** 待つ間に閉じたら、あとから開いた別の画面を閉じない */
  const isOpen = useIsOpen();
  /** 保存はできたが、ブラウザが新しいタブを止めたモデル */
  const [blocked, setBlocked] = useState<{ id: string; fileName: string }>();
  return (
    <Dialog title={props.title} onClose={onClose}>
      {blocked ? (
        <>
          <p>{t("open.savedTo", { file: blocked.fileName })}</p>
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
                label: t("open.newFile"),
                button: t("open.saveHere"),
                initial: props.initial,
                onName: async (folder, name) => {
                  let fileName = "";
                  const opened = await openTabAfter(t("api.preparing"), async () => {
                    const made = await saveNew(folder, name, model);
                    fileName = made.fileName;
                    return made.id;
                  });
                  onSaved(fileName);
                  if (opened.blocked) setBlocked({ id: opened.id, fileName });
                  else if (isOpen()) onClose();
                },
              }}
            />
          )}
        </>
      )}
    </Dialog>
  );
}
