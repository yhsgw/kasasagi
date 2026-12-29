// ほかで変わったファイルについての知らせ。図の上に重ね、図の大きさも見えている範囲も変えない。
// 見落とさないよう、時間では消さない。
import { describeOutside, type OutsideChange } from "../../core/outside.ts";
import { type Message, message } from "../../i18n/message.ts";
import { useText } from "../text.tsx";
import type { Outside } from "../useOutside.ts";

function textOf(outside: Outside): Message {
  switch (outside.kind) {
    case "unsaved":
      return message("outside.unsaved");
    case "waiting":
      return message("outside.waiting");
    case "database":
      return message("outside.database");
    case "gone":
      return message("outside.gone");
    case "unreadable": {
      const { reason, path, issue } = outside;
      return path === undefined || issue === undefined
        ? message("outside.unreadable", { reason })
        : message("outside.unreadableAt", { reason, path, issue });
    }
  }
}

export function OutsideBar(props: {
  /** 反映していない変更 */
  outside: Outside | undefined;
  /** 反映して、まだ見ていない変更 */
  unseen: OutsideChange | undefined;
  /** 図で見せられるものがあるか */
  canShow: boolean;
  canUndo: boolean;
  onShow(): void;
  onUndo(): void;
  /** 見終わった */
  onSeen(): void;
  /** 違いを見て、どちらを残すかを選ぶ */
  onSettle(): void;
  onReopen(): void;
}) {
  const t = useText();
  const { outside, unseen } = props;
  if (!outside && !unseen) return null;
  const button = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick}>
      {label}
    </button>
  );
  return (
    <section className="outside" aria-label={t("outside.label")}>
      {outside && (
        <div role="status">
          <p>{t.say(textOf(outside))}</p>
          {outside.kind === "unsaved" && button(t("outside.compare"), props.onSettle)}
          {outside.kind === "gone" && button(t("outside.choose"), props.onSettle)}
          {outside.kind === "database" && button(t("outside.reopen"), props.onReopen)}
        </div>
      )}
      {unseen && (
        <div role="status">
          <p>{t(outside ? "outside.appliedBefore" : "outside.applied")}</p>
          <ul>
            {describeOutside(unseen).map((text) => (
              <li key={text.key}>{t.say(text)}</li>
            ))}
          </ul>
          {props.canShow && button(t("outside.show"), props.onShow)}
          {props.canUndo && button(t("common.undo"), props.onUndo)}
          {button(t("common.close"), props.onSeen)}
        </div>
      )}
    </section>
  );
}
