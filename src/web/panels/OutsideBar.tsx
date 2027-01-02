// ほかで変わったファイルについての知らせ。図の上に重ね、図の大きさも見えている範囲も変えない。
// 見落とさないよう、時間では消さない。
import { describeOutside, type Remaining } from "../../core/outside.ts";
import { type Message, message, type Text } from "../../i18n/message.ts";
import { useText } from "../text.tsx";
import type { Outside } from "../useOutside.ts";

function textOf(outside: Outside): Message {
  switch (outside.kind) {
    case "unsaved":
      return message("outside.unsaved");
    case "undone":
      return message("outside.undoneEdits");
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
  /** 反映して、まだ確認していない変更。一覧を開いている間は、同じことを重ねて出さないように省く */
  unchecked: Remaining | undefined;
  canUndo: boolean;
  /** 図で見せ、一覧を開く */
  onShow(): void;
  onUndo(): void;
  onCheck(): void;
  /** 違いを見て、どちらを残すかを選ぶ */
  onSettle(): void;
  onReopen(): void;
  /** やり直せる編集をあきらめて、反映する */
  onAccept(): void;
  /** 保存していない編集の控えを残せない理由 */
  unkept: Text | undefined;
  onCloseUnkept(): void;
}) {
  const t = useText();
  const { outside, unchecked, unkept } = props;
  if (!outside && !unchecked && unkept === undefined) return null;
  /** waits は、押したことを受け付けて、答えを待っているところ。disabled にすると、フォーカスが失われる */
  const button = (label: string, onClick: () => void, waits = false) => (
    <button type="button" aria-disabled={waits || undefined} onClick={waits ? undefined : onClick}>
      {label}
    </button>
  );
  return (
    <section className="outside" aria-label={t(outside || unchecked ? "outside.label" : "unsaved.bar")}>
      {outside && (
        <div role="status">
          <p>{t.say(textOf(outside))}</p>
          {outside.kind === "unsaved" && button(t("outside.compare"), props.onSettle)}
          {(outside.kind === "undone" || (outside.kind === "waiting" && outside.accepted)) &&
            button(t("outside.accept"), props.onAccept, outside.accepted)}
          {outside.kind === "gone" && button(t("outside.choose"), props.onSettle)}
          {outside.kind === "database" && button(t("outside.reopen"), props.onReopen)}
        </div>
      )}
      {unchecked && (
        <div role="status">
          <p>{t(outside ? "outside.appliedBefore" : "outside.applied")}</p>
          <ul>
            {describeOutside(unchecked).map((text) => (
              <li key={text.key}>{t.say(text)}</li>
            ))}
          </ul>
          {button(t("outside.show"), props.onShow)}
          {props.canUndo && button(t("common.undo"), props.onUndo)}
          {button(t("outside.check"), props.onCheck)}
        </div>
      )}
      {unkept !== undefined && (
        <div role="status">
          <p>{t("unsaved.notKept", { reason: unkept })}</p>
          {button(t("common.close"), props.onCloseUnkept)}
        </div>
      )}
    </section>
  );
}
