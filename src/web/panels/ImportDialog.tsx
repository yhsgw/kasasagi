import { useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import { detailText, NOTE_NAMES, targetText } from "../../core/dialects/note-text.ts";
import type { Model } from "../../core/model.ts";
import { type ApiError, type Imported, importFiles, importModel } from "../api.ts";
import { Dialog } from "./fields.tsx";
import { ConnectionFields, FileFields, WayToRead } from "./SourceFields.tsx";

/** 取り込みを実行する。失敗の表示と、終わったあとの切り替えは、呼ばれた側で受け持つ */
type Run = (load: () => Promise<Imported>) => Promise<void>;

export function ImportDialog(props: {
  model: Model;
  /** 取り込んだモデルで、今の図を置き換える */
  onImported(model: Model): void;
  /** 置き換えずに、比べて取り入れる */
  onCompare(kind: "database" | "file"): void;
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
        <button type="submit" className={replacing ? "" : "primary"} disabled={busy}>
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
      {replacing && (
        <section className="recommend">
          <p>
            今の図には {size}
            があります。今のモデルと比べれば、配置や論理名を残したまま、選んだ違いだけを取り入れられます。
          </p>
          <button
            type="button"
            className="primary"
            onClick={() => props.onCompare(fromFile ? "file" : "database")}
          >
            今のモデルと比べて取り入れる
          </button>
          <h3>すべてを置き換えて取り込む</h3>
        </section>
      )}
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

function ImportResult(props: Imported & { rewrites: boolean | undefined; onClose(): void }) {
  const { tables, relations, views } = props.model;
  const groups = [...Map.groupBy(props.skipped, (s) => s.code)];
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
            {groups.map(([code, items]) => (
              <details key={code} open={items.length <= 20}>
                <summary>
                  {NOTE_NAMES[code]}({items.length} 件)
                </summary>
                <ul>
                  {items.map((s, i) => (
                    <li key={i}>
                      <code>{targetText(s)}</code> {detailText(s.detail)}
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
