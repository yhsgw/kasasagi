// DB の接続先か、読むファイルの入力。取り込みと、比べる相手の指定で使う。
import { type ReactNode, useState } from "react";
import type { ConnectionForm, Importing } from "../../core/dialects/dialect.ts";
import type { Model } from "../../core/model.ts";
import { useText } from "../text.tsx";

const EMPTY: ConnectionForm = { host: "", port: "", database: "", user: "", password: "", tls: "" };

export function ConnectionFields(props: {
  model: Model;
  connection: NonNullable<Importing["connection"]>;
  onSubmit(form: ConnectionForm, schema: string): void;
  footer: ReactNode;
}) {
  const t = useText();
  const { model, connection } = props;
  // 接続情報はこの画面の中だけで持ち、閉じると消える
  const [form, setForm] = useState(EMPTY);
  const [schema, setSchema] = useState(model.schema ?? "");
  return (
    <>
      <p className="hint">{t("source.hint", { fallback: connection.fallback })}</p>
      <form
        className="connection"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          props.onSubmit(form, schema.trim());
        }}
      >
        {connection.fields.map(([key, label, placeholder]) => (
          <label className="labeled" key={key}>
            <span>{t.say(label)}</span>
            <input
              type={key === "password" ? "password" : "text"}
              autoComplete={key === "password" ? "new-password" : "off"}
              spellCheck={false}
              placeholder={t.say(placeholder)}
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </label>
        ))}
        <label className="labeled">
          <span>{t("source.tls")}</span>
          <select
            value={form.tls}
            onChange={(e) => setForm({ ...form, tls: e.target.value as ConnectionForm["tls"] })}
          >
            {connection.tls.map(([value, label]) => (
              <option key={value} value={value}>
                {t.say(label)}
              </option>
            ))}
          </select>
        </label>
        {connection.schema && (
          <label className="labeled">
            <span>{t("source.schema")}</span>
            <input type="text" required value={schema} onChange={(e) => setSchema(e.target.value)} />
          </label>
        )}
        {props.footer}
      </form>
    </>
  );
}

export function FileFields(props: {
  multiple: boolean;
  onSubmit(files: File[]): void;
  /** 選ぶファイルの説明 */
  children: ReactNode;
  footer: ReactNode;
}) {
  const t = useText();
  const [files, setFiles] = useState<File[]>([]);
  return (
    <form
      className="from-file"
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit(files);
      }}
    >
      {props.children}
      <label className="labeled">
        <span>{t("source.files")}</span>
        <input
          type="file"
          required
          multiple={props.multiple}
          onChange={(e) => setFiles([...(e.target.files ?? [])])}
        />
      </label>
      {props.footer}
    </form>
  );
}

/** DB の定義を、ファイルに書き出す方法 */
export function WayToRead({ file }: { file: NonNullable<Importing["file"]> }) {
  const t = useText();
  const [copied, setCopied] = useState<"common.copied" | "source.copyFailed">();
  const { query } = file;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("common.copied"),
      () => setCopied("source.copyFailed"),
    );
  return (
    <>
      <p className="hint">{t.say(file.hint)}</p>
      {query !== undefined && (
        <>
          <textarea aria-label={t("source.query")} readOnly value={query} spellCheck={false} />
          <div className="actions">
            <span role="status">{copied && t(copied)}</span>
            <button type="button" onClick={() => void copy(query)}>
              {t("source.copySql")}
            </button>
          </div>
        </>
      )}
      <p className="hint">{t("source.example")}</p>
      <pre className="command">{file.command.map((line) => t.say(line)).join("\n")}</pre>
    </>
  );
}
