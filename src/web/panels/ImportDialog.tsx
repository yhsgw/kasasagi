import { useState } from "react";
import type { Skipped } from "../../core/dialects/dialect.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import type { Model } from "../../core/model.ts";
import { type ApiError, type ConnectionForm, importModel } from "../api.ts";
import { Dialog } from "./fields.tsx";

const EMPTY: ConnectionForm = { host: "", port: "", database: "", user: "", password: "", tls: "" };

const FIELDS: [keyof ConnectionForm, string, string][] = [
  ["host", "ホスト", "PGHOST"],
  ["port", "ポート", "PGPORT(既定 5432)"],
  ["database", "データベース", "PGDATABASE"],
  ["user", "ユーザー", "PGUSER"],
  ["password", "パスワード", "PGPASSWORD / ~/.pgpass"],
];

export function ImportDialog(props: {
  model: Model;
  /** 取り込んだモデルで、今の図を置き換える */
  onImported(model: Model): void;
  onClose(): void;
}) {
  // 接続情報はこの画面の中だけで持ち、閉じると消える
  const [form, setForm] = useState(EMPTY);
  const [schema, setSchema] = useState(props.model.schema);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ tables: number; relations: number; skipped: Skipped[] }>();

  if (result) return <ImportResult {...result} onClose={props.onClose} />;

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const { model, skipped } = await importModel(form, schema.trim(), props.model.name);
      setForm(EMPTY);
      props.onImported(model);
      setResult({ tables: model.tables.length, relations: model.relations.length, skipped });
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const replacing = props.model.tables.length > 0;
  return (
    <Dialog title={`${dialectOf(props.model).label} から取り込む`} onClose={props.onClose}>
      <p className="hint">
        テーブルの定義だけを読み取り専用で読みます。接続情報は保存しません。空欄の項目には、kasasagi
        を起動したときの環境変数か ~/.pgpass の値を使います。
      </p>
      <form
        className="connection"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        {FIELDS.map(([key, label, placeholder]) => (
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
            <option value="">環境変数 PGSSLMODE に従う(なければ暗号化しない)</option>
            <option value="verify">暗号化し、サーバーの証明書も確かめる</option>
            <option value="encrypt">暗号化する(証明書は確かめない)</option>
            <option value="off">暗号化しない</option>
          </select>
        </label>
        <label className="labeled">
          <span>スキーマ</span>
          <input type="text" required value={schema} onChange={(e) => setSchema(e.target.value)} />
        </label>
        {replacing && (
          <p className="problem">
            今の図({props.model.tables.length} テーブル)を置き換えます。「元に戻す」で戻せます。
          </p>
        )}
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
      </form>
    </Dialog>
  );
}

function ImportResult(props: { tables: number; relations: number; skipped: Skipped[]; onClose(): void }) {
  const groups = [...Map.groupBy(props.skipped, (s) => s.kind)];
  return (
    <Dialog title="取り込みの結果" onClose={props.onClose} wide>
      <p>
        テーブル {props.tables} 件、リレーション {props.relations} 件を取り込みました。まだ保存していません。
      </p>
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
