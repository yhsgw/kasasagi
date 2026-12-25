import { type ReactNode, useState } from "react";
import type { ConnectionForm, Importing } from "../../core/dialects/dialect.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import type { Model } from "../../core/model.ts";
import { type ApiError, type Imported, importFiles, importModel } from "../api.ts";
import { Dialog } from "./fields.tsx";

const EMPTY: ConnectionForm = { host: "", port: "", database: "", user: "", password: "", tls: "" };

/** 取り込みを実行する。失敗の表示と、終わったあとの切り替えは、呼ばれた側で受け持つ */
type Run = (load: () => Promise<Imported>) => Promise<void>;

export function ImportDialog(props: {
  model: Model;
  /** 取り込んだモデルで、今の図を置き換える */
  onImported(model: Model): void;
  onClose(): void;
}) {
  const { label, importing } = dialectOf(props.model);
  const { connection, file } = importing;
  const [fromFile, setFromFile] = useState(connection === undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Imported>();

  if (result)
    return (
      <ImportResult {...result} rewrites={dialectOf(props.model).views.rewrites} onClose={props.onClose} />
    );

  const run: Run = async (load) => {
    setBusy(true);
    setError("");
    try {
      const { model, skipped } = await load();
      props.onImported(model);
      setResult({ model, skipped });
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const { tables, views } = props.model;
  const replacing = tables.length + views.length > 0;
  const size = `${tables.length} テーブル${views.length > 0 ? `、${views.length} ビュー` : ""}`;
  const footer = (
    <>
      {replacing && <p className="problem">今の図({size})を置き換えます。「元に戻す」で戻せます。</p>}
      {error !== "" && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "読んでいます…" : replacing ? "置き換えて取り込む" : "取り込む"}
        </button>
      </div>
    </>
  );
  const choose = (value: boolean) => {
    setError("");
    setFromFile(value);
  };
  return (
    <Dialog title={`${label} から取り込む`} onClose={props.onClose}>
      {connection && file && (
        <fieldset className="choices" aria-label="取り込み方">
          <label>
            <input type="radio" checked={!fromFile} onChange={() => choose(false)} />
            DB に接続する
          </label>
          <label>
            <input type="radio" checked={fromFile} onChange={() => choose(true)} />
            ファイルから読む
          </label>
        </fieldset>
      )}
      {connection && !fromFile && (
        <ConnectionFields {...props} connection={connection} run={run} footer={footer} />
      )}
      {file && fromFile && <FileFields {...props} file={file} run={run} footer={footer} />}
    </Dialog>
  );
}

function ConnectionFields(props: {
  model: Model;
  connection: NonNullable<Importing["connection"]>;
  run: Run;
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
          void props.run(() => importModel(model.database, form, schema.trim(), model.name));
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

function FileFields(props: {
  model: Model;
  file: NonNullable<Importing["file"]>;
  run: Run;
  footer: ReactNode;
}) {
  const { model, file } = props;
  const [files, setFiles] = useState<File[]>([]);
  const [copied, setCopied] = useState("");
  const { query } = file;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("コピーしました"),
      () => setCopied("コピーできませんでした。文を選んでコピーしてください"),
    );
  return (
    <form
      className="from-file"
      onSubmit={(e) => {
        e.preventDefault();
        void props.run(() => importFiles(model.database, files, model.name));
      }}
    >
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
      <label className="labeled">
        <span>読むファイル</span>
        <input
          type="file"
          required
          multiple={file.multiple}
          onChange={(e) => setFiles([...(e.target.files ?? [])])}
        />
      </label>
      {props.footer}
    </form>
  );
}

function ImportResult(props: Imported & { rewrites: boolean | undefined; onClose(): void }) {
  const { tables, relations, views } = props.model;
  const groups = [...Map.groupBy(props.skipped, (s) => s.kind)];
  return (
    <Dialog title="取り込みの結果" onClose={props.onClose} wide>
      <p>
        テーブル {tables.length} 件、リレーション {relations.length} 件
        {views.length > 0 && `、ビュー ${views.length} 件`}を取り込みました。まだ保存していません。
      </p>
      {props.rewrites && views.length > 0 && (
        <p className="hint">
          ビューの SELECT 文は、DB が書き直したものです。書いたときの改行とコメントは残っていません。
        </p>
      )}
      {groups.length === 0 ? (
        <p className="hint">取り込めなかったものはありません。</p>
      ) : (
        <section aria-label="取り込めなかったもの">
          <h3>取り込めなかったもの({props.skipped.length} 件)</h3>
          <p className="hint">この図から作る DDL には、次のものが含まれません。</p>
          <div className="skipped">
            {groups.map(([kind, items]) => (
              <details key={kind} open={items.length <= 20}>
                <summary>
                  {kind}({items.length} 件)
                </summary>
                <ul>
                  {items.map((s, i) => (
                    <li key={i}>
                      <code>{s.name}</code> {s.detail}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
        </section>
      )}
    </Dialog>
  );
}
