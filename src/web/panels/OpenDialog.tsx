// 編集中に、ほかのモデルを開くか、新しく作る。別のタブで開くので、このタブの編集は残る。
import { useEffect, useState } from "react";
import type { Text } from "../../i18n/message.ts";
import { createModel, loadStart, type Start } from "../api.ts";
import { useIsOpen } from "../seen.ts";
import { openTab, openTabAfter, urlOf } from "../tabs.ts";
import { reasonOf, useText } from "../text.tsx";
import type { Doc } from "../useDocument.ts";
import { Dialog } from "./fields.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { UnsavedList } from "./UnsavedList.tsx";

export const folderOf = (place: string): string => place.slice(0, place.lastIndexOf("/")) || "/";

/** 起動のときに渡されたもの。読めなければ、理由を返す */
export function useStart(): { start?: Start; problem?: Text } {
  const [state, setState] = useState<{ start?: Start; problem?: Text }>({});
  useEffect(() => {
    loadStart().then(
      (start) => setState({ start }),
      (e) => setState({ problem: reasonOf(e) }),
    );
  }, []);
  return state;
}

export function Problem({ text }: { text: Text | undefined }) {
  const t = useText();
  if (text === undefined) return null;
  return (
    <p className="problem" role="alert">
      {t.say(text)}
    </p>
  );
}

/** ブラウザが新しいタブを止めたときの、代わりのリンク */
export function Blocked({ id, onOpened }: { id: string; onOpened(): void }) {
  const t = useText();
  return (
    <p className="problem" role="alert">
      {t("open.blocked")}
      <a href={urlOf(id)} target="_blank" rel="noreferrer" onClick={onOpened}>
        {t("open.blockedLink")}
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
  const t = useText();
  const [blocked, setBlocked] = useState(props.blocked);
  const isOpen = useIsOpen();
  return (
    <Dialog title={t("open.title")} onClose={onClose}>
      <p className="hint">{t("open.hint")}</p>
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
            label: t("open.newName"),
            button: t("open.createHere"),
            onName: async (folder, name) => {
              const made = await openTabAfter(
                t("api.preparing"),
                async () => (await createModel(folder, name)).id,
              );
              if (made.blocked) setBlocked(made.id);
              else if (isOpen()) onClose();
            },
          }}
        >
          <UnsavedList onOpened={onClose} />
        </ModelPicker>
      )}
    </Dialog>
  );
}
