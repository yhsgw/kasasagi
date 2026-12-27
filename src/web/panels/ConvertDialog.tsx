import { useMemo, useState } from "react";
import { type ConversionNote, convertModel } from "../../core/convert/index.ts";
import { choiceLabel, dialectOf } from "../../core/dialects/index.ts";
import { DATABASES, type Database, type Model } from "../../core/model.ts";
import { serializeModel } from "../../core/serialize.ts";
import { baseName, download } from "../image.ts";
import { Dialog } from "./fields.tsx";

const GROUPS: [ConversionNote["status"], string, string][] = [
  [
    "stuck",
    "直せないもの",
    "変換先の DB に当たるものがないか、このままでは DDL やデータの追加が失敗します。下書きを開いて直してください。",
  ],
  ["dropped", "落としたもの", "変換先の DB にないので、下書きに含めません。"],
  ["check", "確認が必要なもの", "意味や範囲が変わることがあります。"],
  ["fixed", "直したもの", "変換先の DB の書き方にしました。"],
];

/** 今のモデルから、別の DB の下書きを作って、別のファイルとして保存する。今のモデルは変えない */
export function ConvertDialog(props: {
  model: Model;
  fileName: string;
  /** フォルダを選んで保存し、別のタブで開く */
  onSaveAs(draft: Model, name: string): void;
  onClose(): void;
}) {
  const { model } = props;
  const choices = DATABASES.filter((d) => d !== model.database);
  const [to, setTo] = useState<Database>(choices[0] as Database);
  const [saved, setSaved] = useState("");
  const { model: draft, notes } = useMemo(() => convertModel(model, to), [model, to]);
  const { label } = dialectOf(draft);
  const name = `${baseName(props.fileName)}.${to}`;
  const save = () => {
    download(new Blob([serializeModel(draft)], { type: "application/json" }), `${name}.kasasagi.json`);
    setSaved(`${name}.kasasagi.json をダウンロードしました`);
  };
  return (
    <Dialog title="別の DB の下書きを作る" onClose={props.onClose} wide>
      <p className="hint">
        今のモデルは変えずに、別の DB
        のモデルを新しいファイルとして作ります。できるのは下書きです。下の一覧を見て、直してから使ってください。
      </p>
      <label className="labeled">
        <span>変換先の DB</span>
        <select
          value={to}
          onChange={(e) => {
            setTo(e.target.value as Database);
            setSaved("");
          }}
        >
          {choices.map((d) => (
            <option key={d} value={d}>
              {choiceLabel(d)}
            </option>
          ))}
        </select>
      </label>
      {notes.length === 0 && <p className="hint">書き方を変えたものはありません。</p>}
      <div className="skipped">
        {GROUPS.map(([status, title, hint]) => (
          <NoteGroup
            key={`${to} ${status}`}
            status={status}
            title={title}
            hint={hint}
            notes={notes.filter((n) => n.status === status)}
          />
        ))}
      </div>
      <div className="actions">
        <span role="status">{saved}</span>
        <button type="button" onClick={save}>
          {label} の下書きをダウンロード
        </button>
        <button type="button" className="primary" onClick={() => props.onSaveAs(draft, name)}>
          {label} の下書きを保存して開く…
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
  if (notes.length === 0) return null;
  const lines = [...Map.groupBy(notes, (n) => n.message)];
  return (
    <section aria-label={title}>
      <h3>
        {title}({notes.length} 件)
      </h3>
      <p className={props.status === "stuck" ? "problem" : "hint"}>{props.hint}</p>
      <ul>
        {lines.map(([message, items]) => (
          <li key={message}>
            {message}:{" "}
            {items.slice(0, 20).map((n, i) => (
              <span key={n.target}>
                {i > 0 && "、"}
                <code>{n.target}</code>
              </span>
            ))}
            {items.length > 20 && ` ほか ${items.length - 20} 件`}
          </li>
        ))}
      </ul>
    </section>
  );
}
