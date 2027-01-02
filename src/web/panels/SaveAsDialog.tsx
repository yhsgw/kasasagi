// 別名で保存。新しいファイルに書いて、別のタブで開く。このタブの扱うファイルと編集は変えない。
import { useState } from "react";
import type { Model } from "../../core/model.ts";
import { isUnread } from "../../core/not-imported.ts";
import { loadRecord, type SavedChange, saveNew } from "../api.ts";
import { changeFor, recordAfter } from "../record-change.ts";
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
  /** isRecordLeft は、取り込めなかった定義の記録を読めないので、写せなかったとき */
  onSaved(fileName: string, isRecordLeft: boolean): void;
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
                  let record: SavedChange | undefined;
                  const opened = await openTabAfter(t("api.preparing"), async () => {
                    record = await recordToCopy(current);
                    const made = await saveNew(folder, name, model, record ?? { renamed: [], fresh: true });
                    fileName = made.fileName;
                    return made.id;
                  });
                  onSaved(fileName, record === undefined);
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

/** 取り込めなかった定義の記録を、保存していない取り込みの分も含めて、新しいファイルに写す。読めなければ undefined */
async function recordToCopy(doc: Doc): Promise<SavedChange | undefined> {
  const file = await loadRecord(doc).catch(() => undefined);
  const found = file && recordAfter(file.found, changeFor(doc.saved, doc.history.present));
  if (!file || (found && isUnread(found))) return undefined;
  const { database, notImported: items } = found ?? {};
  return { renamed: [], fresh: true, ...(database && items && { set: { database, known: [], items } }) };
}
