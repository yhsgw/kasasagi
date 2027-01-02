// 比べた DB と、取り込めなかったものの記録との違い。押したときだけ、記録を今の DB に合わせる。
import { useMemo, useState } from "react";
import type { Renames } from "../../core/compare/diff.ts";
import type { Other } from "../../core/compare/evaluate.ts";
import type { Model } from "../../core/model.ts";
import { fitTo } from "../../core/not-imported-fit.ts";
import { message, type Text } from "../../i18n/message.ts";
import { useText } from "../text.tsx";
import type { RecordState } from "../useRecord.ts";

export function RecordFit(props: {
  record: RecordState;
  mine: Model;
  other: Other;
  renames: Renames;
  /** 保存していない変更がある。記録は、保存したモデルの名前で書く */
  unsaved: boolean;
  /** 読み直しているか、比べ直している */
  waiting: boolean;
}) {
  const { record, mine, other, renames, unsaved, waiting } = props;
  const t = useText();
  const [done, setDone] = useState<Text>();
  const fit = useMemo(
    () => (record.file ? fitTo(record.found, mine, other, renames.tables) : undefined),
    [record.file, record.found, mine, other, renames],
  );
  if (record.unread !== undefined)
    return (
      <p className="problem" role="alert">
        {t.say(record.unread)}
      </p>
    );
  if (!fit || !record.file) return null;
  const { added, changed, gone, set } = fit;
  const isNew = record.file.revision === null;
  if (added + changed + gone === 0)
    return done === undefined ? null : (
      <p className="hint" role="status">
        {t.say(done)}
      </p>
    );
  const parts = [
    ...(added > 0 ? [message("compare.recordAdded", { count: added })] : []),
    ...(changed > 0 ? [message("compare.recordChanged", { count: changed })] : []),
    ...(gone > 0 ? [message("compare.recordGone", { count: gone })] : []),
  ];
  const { fileName } = record.file;
  return (
    <section className="record-fit" aria-label={t("compare.record")}>
      <p>{isNew ? t("compare.recordNone", { count: added }) : t("compare.recordDiffers", { parts })}</p>
      {added + changed > 0 && <p className="hint">{t("compare.recordSecrets")}</p>}
      <button
        type="button"
        disabled={unsaved || waiting || record.busy}
        onClick={() => {
          setDone(undefined);
          void record.change({ set }).then((ok) => {
            if (ok) setDone(message("compare.recordDone", { file: fileName }));
          });
        }}
      >
        {t(isNew ? "compare.recordCreate" : "compare.recordFit")}
      </button>
      {unsaved && <p className="hint">{t("compare.recordLater")}</p>}
      {record.problem !== undefined && (
        <p className="problem" role="alert">
          {t.say(record.problem)}
        </p>
      )}
    </section>
  );
}
