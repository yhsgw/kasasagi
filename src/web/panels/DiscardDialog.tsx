import { useText } from "../text.tsx";
import { Dialog } from "./fields.tsx";

/** 残っている編集を捨てる前の確認 */
export function DiscardDialog(props: { onDiscard(): void; onClose(): void }) {
  const t = useText();
  return (
    <Dialog title={t("unsaved.discard")} onClose={props.onClose}>
      <p>{t("unsaved.confirm")}</p>
      <div className="actions">
        <button type="button" onClick={props.onClose}>
          {t("unsaved.keep")}
        </button>
        <button type="button" className="danger" onClick={props.onDiscard}>
          {t("unsaved.confirmDiscard")}
        </button>
      </div>
    </Dialog>
  );
}
