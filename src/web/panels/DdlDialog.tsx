import { useMemo, useState } from "react";
import type { DesignIssue } from "../../core/dialects/dialect.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import type { Model } from "../../core/model.ts";
import { baseName, download } from "../image.ts";
import { Dialog } from "./fields.tsx";

export function DdlDialog(props: {
  model: Model;
  fileName: string;
  onPick(issue: DesignIssue): void;
  onClose(): void;
}) {
  const { model } = props;
  const dialect = dialectOf(model);
  const ddl = useMemo(() => dialect.generateDdl(model), [dialect, model]);
  const issues = useMemo(() => dialect.checkDesign(model), [dialect, model]);
  const [copied, setCopied] = useState("");
  const errors = issues.filter((i) => i.severity === "error").length;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ddl);
      setCopied("コピーしました");
    } catch {
      setCopied("コピーできませんでした。下の文を選んでコピーしてください");
    }
  };
  const save = () =>
    download(new Blob([ddl], { type: "application/sql" }), `${baseName(props.fileName)}.sql`);

  return (
    <Dialog title={`DDL(${dialect.label})`} onClose={props.onClose} wide>
      {dialect.ddlNote !== undefined && <p className="hint">{dialect.ddlNote}</p>}
      {model.views.length > 0 && (
        <p className="hint">
          ビューの SELECT 文の中身は、ほとんど確かめていません。テスト用の DB で流して、確かめてください。
        </p>
      )}
      {issues.length === 0 ? (
        <p className="hint">設計の誤りは見つかりませんでした。</p>
      ) : (
        <section aria-label="設計の指摘">
          <h3>
            設計の指摘(エラー {errors} 件、注意 {issues.length - errors} 件)
          </h3>
          {errors > 0 && <p className="problem">エラーを直すまで、この DDL は途中で失敗します。</p>}
          <ul className="issues">
            {issues.slice(0, 200).map((i) => (
              <li key={i.severity + i.message}>
                <b className={i.severity}>{i.severity === "error" ? "エラー" : "注意"}</b>
                {i.table === undefined && i.relation === undefined ? (
                  i.message
                ) : (
                  <button type="button" title="この場所を開く" onClick={() => props.onPick(i)}>
                    {i.message}
                  </button>
                )}
              </li>
            ))}
            {issues.length > 200 && <li>ほか {issues.length - 200} 件</li>}
          </ul>
        </section>
      )}
      <textarea className="ddl" aria-label="DDL" readOnly value={ddl} spellCheck={false} />
      <div className="actions">
        <span role="status">{copied}</span>
        <button type="button" onClick={() => void copy()}>
          コピー
        </button>
        <button type="button" className="primary" onClick={save}>
          ファイルに保存
        </button>
      </div>
    </Dialog>
  );
}
