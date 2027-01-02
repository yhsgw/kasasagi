// 「モデルを開く」に出す、保存していない編集の一覧。移したり改名したりしたファイルの分は、ここからだけ見つかる。
import { useCallback, useEffect, useRef, useState } from "react";
import { visible } from "../../core/compare/safe-text.ts";
import { type Message, message } from "../../i18n/message.ts";
import { ApiError, dropUnsaved, type LeftoverOf, readUnsaved } from "../api.ts";
import { urlOf } from "../tabs.ts";
import { reasonOf, useText } from "../text.tsx";
import { findLeftAnywhere } from "../unsaved.ts";
import { DiscardDialog } from "./DiscardDialog.tsx";

/** onOpened を渡すと、別のタブで開く。今のタブで開いているモデルも、新しく開くと尋ねられる */
export function UnsavedList({ onOpened }: { onOpened?: () => void }) {
  const t = useText();
  const [edits, setEdits] = useState<LeftoverOf[]>([]);
  const [problem, setProblem] = useState<Message>();
  const [discarding, setDiscarding] = useState<LeftoverOf>();
  const list = useRef<HTMLElement>(null);
  /** 捨てた項目の位置と、フォーカスを置ける範囲。押したボタンは消えるので、次の項目へ移る */
  const from = useRef<{ at: number; area: Element | null }>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 一覧が変わったときに動かす
  useEffect(() => {
    const before = from.current;
    from.current = undefined;
    if (!before || document.activeElement !== document.body) return;
    const left = list.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [];
    const next = left[Math.min(before.at, left.length - 1)];
    (next ?? before.area?.querySelector<HTMLElement>("[data-item], .place button, input"))?.focus();
  }, [edits]);
  const load = useCallback(() => void findLeftAnywhere().then(setEdits), []);
  useEffect(load, [load]);

  const discard = async (wanted: LeftoverOf) => {
    setDiscarding(undefined);
    setProblem(undefined);
    from.current = { at: edits.indexOf(wanted), area: list.current?.closest(".picker") ?? null };
    try {
      const { version, ...kept } = await readUnsaved(wanted, wanted.edit);
      // 一覧に出したあとで、ほかのブラウザから新しい編集が届いていたら、捨てない
      if ("problem" in kept || kept.editedAt === wanted.editedAt)
        await dropUnsaved(wanted, wanted.edit, version);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "moved"))
        setProblem(message("open.discardFailed", { reason: reasonOf(e) }));
    }
    load();
  };

  if (edits.length === 0) return null;
  return (
    <section ref={list} aria-label={t("open.unsaved")}>
      <h3>{t("open.unsaved")}</h3>
      {problem && (
        <p className="problem" role="alert">
          {t.say(problem)}
        </p>
      )}
      <ul>
        {edits.map((e) => (
          <li key={e.edit} className="leftover">
            <a
              href={urlOf(e.id)}
              data-item={e.edit}
              {...(onOpened && { target: "_blank", rel: "noreferrer", onClick: onOpened })}
            >
              <bdi>{visible(e.name)}</bdi>
              <small>
                <bdi>{visible(e.folder)}</bdi>
              </small>
              <small>{t.dateTime(new Date(e.editedAt))}</small>
              {e.missing && <small>{t("open.unsavedMissing")}</small>}
            </a>
            <button
              type="button"
              className="danger"
              aria-label={t("open.discardOf", { file: visible(e.name) })}
              onClick={() => setDiscarding(e)}
            >
              {t("unsaved.confirmDiscard")}
            </button>
          </li>
        ))}
      </ul>
      {discarding && (
        <DiscardDialog onDiscard={() => void discard(discarding)} onClose={() => setDiscarding(undefined)} />
      )}
    </section>
  );
}
