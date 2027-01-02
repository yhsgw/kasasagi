import { useMemo, useState } from "react";
import { type ConversionNote, convertModel } from "../../core/convert/index.ts";
import { choiceLabel, dialectOf } from "../../core/dialects/index.ts";
import { DATABASES, type Database, type Model } from "../../core/model.ts";
import { serializeModel } from "../../core/serialize.ts";
import type { Key } from "../../i18n/message.ts";
import { baseName, download } from "../image.ts";
import { useText } from "../text.tsx";
import type { Doc } from "../useDocument.ts";
import { useRecord } from "../useRecord.ts";
import { Dialog } from "./fields.tsx";

const GROUPS = [
  ["stuck", "convert.stuck", "convert.stuckHint"],
  ["dropped", "convert.dropped", "convert.droppedHint"],
  ["check", "convert.check", "convert.checkHint"],
  ["fixed", "convert.fixed", "convert.fixedHint"],
] as const satisfies [ConversionNote["status"], Key, Key][];

/** 今のモデルから、別の DB の下書きを作って、別のファイルとして保存する。今のモデルは変えない */
export function ConvertDialog(props: {
  doc: Doc;
  /** フォルダを選んで保存し、別のタブで開く */
  onSaveAs(draft: Model, name: string): void;
  onClose(): void;
}) {
  const { doc } = props;
  const model = doc.history.present;
  const { found, unread } = useRecord(doc);
  const t = useText();
  const choices = DATABASES.filter((d) => d !== model.database);
  const [to, setTo] = useState<Database>(choices[0] as Database);
  /** ダウンロードしたファイルの名前 */
  const [saved, setSaved] = useState<string>();
  const { model: draft, notes } = useMemo(() => convertModel(model, to), [model, to]);
  const { label } = dialectOf(draft);
  const name = `${baseName(doc.fileName)}.${to}`;
  const save = () => {
    download(new Blob([serializeModel(draft)], { type: "application/json" }), `${name}.kasasagi.json`);
    setSaved(`${name}.kasasagi.json`);
  };
  return (
    <Dialog title={t("convert.title")} onClose={props.onClose} wide>
      <p className="hint">{t("convert.hint")}</p>
      <label className="labeled">
        <span>{t("convert.to")}</span>
        <select
          value={to}
          onChange={(e) => {
            setTo(e.target.value as Database);
            setSaved(undefined);
          }}
        >
          {choices.map((d) => (
            <option key={d} value={d}>
              {t.say(choiceLabel(d))}
            </option>
          ))}
        </select>
      </label>
      {notes.length === 0 && <p className="hint">{t("convert.none")}</p>}
      <div className="skipped">
        {GROUPS.map(([status, title, hint]) => (
          <NoteGroup
            key={`${to} ${status}`}
            status={status}
            title={t(title)}
            hint={t(hint)}
            notes={notes.filter((n) => n.status === status)}
          />
        ))}
      </div>
      {/* ダウンロードで渡せるのは、モデルだけ */}
      {(unread !== undefined || (found && found.notImported.length > 0)) && (
        <p className="hint">{t("convert.recordHint")}</p>
      )}
      <div className="actions">
        <span role="status">{saved !== undefined && t("convert.downloaded", { file: saved })}</span>
        <button type="button" onClick={save}>
          {t("convert.download", { database: label })}
        </button>
        <button type="button" className="primary" onClick={() => props.onSaveAs(draft, name)}>
          {t("convert.save", { database: label })}
        </button>
      </div>
    </Dialog>
  );
}

/** 同じ内容のものは、1 行にまとめる */
function NoteGroup(props: {
  status: ConversionNote["status"];
  title: string;
  hint: string;
  notes: ConversionNote[];
}) {
  const { notes, title } = props;
  const t = useText();
  if (notes.length === 0) return null;
  const lines = [...Map.groupBy(notes, (n) => t.say(n.message))];
  return (
    <section aria-label={title}>
      <h3>{t("convert.group", { title, count: notes.length })}</h3>
      <p className={props.status === "stuck" ? "problem" : "hint"}>{props.hint}</p>
      <ul>
        {lines.map(([message, items]) => (
          <li key={message}>
            {message}:{" "}
            {items.slice(0, 20).map((n, i) => (
              <span key={i}>
                {i > 0 && t("common.comma")}
                <code>{t.say(n.target)}</code>
              </span>
            ))}
            {items.length > 20 && t("common.moreInLine", { count: items.length - 20 })}
          </li>
        ))}
      </ul>
    </section>
  );
}
