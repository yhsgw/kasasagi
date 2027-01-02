import { useState } from "react";
import { visible } from "../../core/compare/safe-text.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import { detailText, NOTE_NAMES, targetText } from "../../core/dialects/note-text.ts";
import type { Model } from "../../core/model.ts";
import { itemsFrom, type NotImported, splitUnchecked, type Unread } from "../../core/not-imported.ts";
import { message, type Text } from "../../i18n/message.ts";
import { type Imported, importFiles, importModel } from "../api.ts";
import { useIsOpen } from "../seen.ts";
import { reasonOf, useText } from "../text.tsx";
import { Dialog } from "./fields.tsx";
import { ConnectionFields, FileFields, WayToRead } from "./SourceFields.tsx";

/** 取り込みを実行する。失敗の表示と、終わったあとの切り替えは、呼ばれた側で受け持つ */
type Run = (load: () => Promise<Imported>) => Promise<void>;

export function ImportDialog(props: {
  model: Model;
  /** 取り込んだモデルで、今の図を置き換える */
  onImported(found: Imported, record: NotImported | Unread | undefined): void;
  /** 取り込めなかった定義の、今の記録。なければ undefined */
  loadRecord(): Promise<NotImported | Unread | undefined>;
  /** 保存したときに、その記録を書くファイル */
  recordFile: string;
  /** 置き換えずに、比べて取り入れる */
  onCompare(kind: "database" | "file"): void;
  onClose(): void;
}) {
  const t = useText();
  const { label, importing } = dialectOf(props.model);
  const { connection, file } = importing;
  const [fromFile, setFromFile] = useState(connection === undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Text>();
  const [result, setResult] = useState<Imported>();
  /** 読んでいる間に閉じたら、取り込まない */
  const isOpen = useIsOpen();

  if (result)
    return (
      <ImportResult
        {...result}
        rewrites={dialectOf(props.model).views.rewrites}
        recordFile={props.recordFile}
        onClose={props.onClose}
      />
    );

  const run: Run = async (load) => {
    setBusy(true);
    setError(undefined);
    try {
      const [found, record] = await Promise.all([load(), props.loadRecord()]);
      if (!isOpen()) return;
      props.onImported(found, record);
      setResult(found);
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
    }
  };

  const { tables, views } = props.model;
  const replacing = tables.length + views.length > 0;
  const size = [
    message("common.tables", { count: tables.length }),
    ...(views.length > 0 ? [message("common.views", { count: views.length })] : []),
  ];
  const footer = (
    <>
      {replacing && <p className="problem">{t("import.replaces", { size })}</p>}
      {error !== undefined && (
        <p className="problem" role="alert">
          {t.say(error)}
        </p>
      )}
      <div className="actions">
        <button type="submit" className={replacing ? "" : "primary"} disabled={busy}>
          {t(busy ? "common.reading" : replacing ? "import.replace" : "import.run")}
        </button>
      </div>
    </>
  );
  const choose = (value: boolean) => {
    setError(undefined);
    setFromFile(value);
  };
  return (
    <Dialog title={t("import.title", { database: label })} onClose={props.onClose}>
      {replacing && (
        <section className="recommend">
          <p>{t("import.recommend", { size })}</p>
          <button
            type="button"
            className="primary"
            onClick={() => props.onCompare(fromFile ? "file" : "database")}
          >
            {t("import.compare")}
          </button>
          <h3>{t("import.replaceAll")}</h3>
        </section>
      )}
      {connection && file && (
        <fieldset className="choices" aria-label={t("import.way")}>
          <label>
            <input type="radio" checked={!fromFile} onChange={() => choose(false)} />
            {t("import.connect")}
          </label>
          <label>
            <input type="radio" checked={fromFile} onChange={() => choose(true)} />
            {t("import.fromFile")}
          </label>
        </fieldset>
      )}
      {connection && !fromFile && (
        <ConnectionFields
          model={props.model}
          connection={connection}
          onSubmit={(form, schema) =>
            void run(() => importModel(props.model.database, form, schema, props.model.name))
          }
          footer={footer}
        />
      )}
      {file && fromFile && (
        <FileFields
          multiple={file.multiple}
          onSubmit={(files) => void run(() => importFiles(props.model.database, files, props.model.name))}
          footer={footer}
        >
          <WayToRead file={file} />
        </FileFields>
      )}
    </Dialog>
  );
}

function ImportResult(
  props: Imported & { rewrites: boolean | undefined; recordFile: string; onClose(): void },
) {
  const t = useText();
  const { tables, relations, views } = props.model;
  const counts = [
    message("import.tables", { count: tables.length }),
    message("import.relationships", { count: relations.length }),
    ...(views.length > 0 ? [message("import.views", { count: views.length })] : []),
  ];
  const { missing, unchecked } = splitUnchecked(props.skipped);
  const groups = [...Map.groupBy(missing, (s) => s.code)];
  return (
    <Dialog title={t("import.result")} onClose={props.onClose} wide>
      <p>{t("import.done", { counts })}</p>
      {props.rewrites && views.length > 0 && <p className="hint">{t("import.rewritten")}</p>}
      {props.skipped.length === 0 ? (
        <p className="hint">{t("import.nothingSkipped")}</p>
      ) : (
        <section aria-label={t("import.skipped")}>
          {missing.length > 0 && (
            <>
              <h3>{t("import.skippedCount", { count: missing.length })}</h3>
              <p className="hint">{t("import.skippedHint")}</p>
            </>
          )}
          {itemsFrom(props.model, props.skipped).length > 0 && (
            <p>{t("import.recorded", { file: visible(props.recordFile) })}</p>
          )}
          <div className="skipped">
            {groups.map(([code, items]) => (
              <details key={code} open={items.length <= 20}>
                <summary>{t("import.group", { kind: NOTE_NAMES[code], count: items.length })}</summary>
                <ul>
                  {items.map((s, i) => (
                    <li key={i}>
                      <code>{t.say(targetText(s))}</code> {t.say(detailText(s.detail))}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
            {unchecked.length > 0 && (
              <>
                <h3>{t("ddl.uncheckedCount", { count: unchecked.length })}</h3>
                <p className="hint">{t("ddl.uncheckedHint")}</p>
                <ul>
                  {unchecked.map((s, i) => (
                    <li key={i}>
                      <code>{t.say(targetText(s))}</code> {t.say(detailText(s.detail))}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </section>
      )}
    </Dialog>
  );
}
