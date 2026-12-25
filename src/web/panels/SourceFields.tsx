// DB の接続先か、読むファイルの入力。取り込みと、比べる相手の指定で使う。
import { type ReactNode, useState } from "react";
import type { ConnectionForm, Importing } from "../../core/dialects/dialect.ts";
import type { Model } from "../../core/model.ts";

const EMPTY: ConnectionForm = { host: "", port: "", database: "", user: "", password: "", tls: "" };

export function ConnectionFields(props: {
  model: Model;
  connection: NonNullable<Importing["connection"]>;
  onSubmit(form: ConnectionForm, schema: string): void;
  footer: ReactNode;
}) {
  const { model, connection } = props;
  // 接続情報はこの画面の中だけで持ち、閉じると消える
  const [form, setForm] = useState(EMPTY);
  const [schema, setSchema] = useState(model.schema ?? "");
  return (
    <>
      <p className="hint">
        テーブルの定義だけを読み取り専用で読みます。接続情報は保存しません。空欄の項目には、
        {connection.fallback}を使います。
      </p>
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
            <span>{label}</span>
            <input
              type={key === "password" ? "password" : "text"}
              autoComplete={key === "password" ? "new-password" : "off"}
              spellCheck={false}
              placeholder={placeholder}
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </label>
        ))}
        <label className="labeled">
          <span>通信の暗号化(TLS)</span>
          <select
            value={form.tls}
            onChange={(e) => setForm({ ...form, tls: e.target.value as ConnectionForm["tls"] })}
          >
            {connection.tls.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {connection.schema && (
          <label className="labeled">
            <span>スキーマ</span>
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
        <span>読むファイル</span>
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
  const [copied, setCopied] = useState("");
  const { query } = file;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("コピーしました"),
      () => setCopied("コピーできませんでした。文を選んでコピーしてください"),
    );
  return (
    <>
      <p className="hint">{file.hint}</p>
      {query !== undefined && (
        <>
          <textarea aria-label="定義を読む SQL" readOnly value={query} spellCheck={false} />
          <div className="actions">
            <span role="status">{copied}</span>
            <button type="button" onClick={() => void copy(query)}>
              SQL をコピー
            </button>
          </div>
        </>
      )}
      <p className="hint">コマンドの例</p>
      <pre className="command">{file.command}</pre>
    </>
  );
}
