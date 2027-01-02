import { useMemo, useState } from "react";
import { dialectOf, findIssues, generateDdl } from "../../core/dialects/index.ts";
import { type FoundIssue, placed } from "../../core/issue.ts";
import { noticeLines, withNotice } from "../../core/not-imported.ts";
import { baseName, download } from "../image.ts";
import { useText } from "../text.tsx";
import type { Doc } from "../useDocument.ts";
import { useRecord } from "../useRecord.ts";
import { Dialog } from "./fields.tsx";
import { NotIncluded } from "./NotIncluded.tsx";

export function DdlDialog(props: { doc: Doc; onPick(issue: FoundIssue): void; onClose(): void }) {
  const { doc } = props;
  const model = doc.history.present;
  const t = useText();
  const dialect = dialectOf(model);
  const record = useRecord(doc);
  const { loaded, found, unread } = record;
  const plain = useMemo(() => generateDdl(model), [model]);
  // 記録を読み終えるまでは、抜けている定義の一覧が入らないので、渡さない
  const ddl = useMemo(() => {
    if (!loaded) return undefined;
    return withNotice(plain, noticeLines(unread === undefined ? found : { problem: "broken" }, model));
  }, [plain, loaded, found, unread, model]);
  const issues = useMemo(
    () => findIssues(model).map((issue) => ({ ...issue, message: t.say(placed(issue.path, issue.text)) })),
    [model, t],
  );
  const [copied, setCopied] = useState<"common.copied" | "ddl.copyFailed">();
  const errors = issues.filter((i) => i.severity === "error").length;

  const copy = async () => {
    if (ddl === undefined) return;
    try {
      await navigator.clipboard.writeText(ddl);
      setCopied("common.copied");
    } catch {
      setCopied("ddl.copyFailed");
    }
  };
  const save = () => {
    if (ddl === undefined) return;
    download(new Blob([ddl], { type: "application/sql" }), `${baseName(doc.fileName)}.sql`);
  };

  return (
    <Dialog title={t("ddl.title", { database: dialect.label })} onClose={props.onClose} wide>
      {dialect.ddlNote !== undefined && <p className="hint">{t.say(dialect.ddlNote)}</p>}
      {model.views.length > 0 && <p className="hint">{t("ddl.viewsHint")}</p>}
      {issues.length === 0 ? (
        <p className="hint">{t("ddl.noIssues")}</p>
      ) : (
        <section aria-label={t("ddl.issues")}>
          <h3>{t("ddl.issuesCount", { errors, warnings: issues.length - errors })}</h3>
          {errors > 0 && <p className="problem">{t("ddl.fails")}</p>}
          <ul className="issues">
            {issues.slice(0, 200).map((i) => (
              <li key={i.severity + i.message}>
                <b className={i.severity}>{t(i.severity === "error" ? "common.error" : "common.warning")}</b>
                {i.table === undefined && i.relation === undefined ? (
                  i.message
                ) : (
                  <button type="button" title={t("ddl.open")} onClick={() => props.onPick(i)}>
                    {i.message}
                  </button>
                )}
              </li>
            ))}
            {issues.length > 200 && <li>{t("common.more", { count: issues.length - 200 })}</li>}
          </ul>
        </section>
      )}
      <NotIncluded record={record} model={model} dirty={model !== doc.saved} />
      {ddl === undefined ? (
        <p className="hint">{t("common.reading")}</p>
      ) : (
        <textarea className="ddl" aria-label="DDL" readOnly value={ddl} spellCheck={false} />
      )}
      <div className="actions">
        <span role="status">{copied && t(copied)}</span>
        <button type="button" disabled={ddl === undefined} onClick={() => void copy()}>
          {t("common.copy")}
        </button>
        <button type="button" className="primary" disabled={ddl === undefined} onClick={save}>
          {t("common.saveToFile")}
        </button>
      </div>
    </Dialog>
  );
}
