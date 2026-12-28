import { visible } from "../../core/compare/safe-text.ts";
import type { ApiError } from "../api.ts";
import { reasonOf, useText } from "../text.tsx";

/** モデルも一覧も出せないときの画面 */
export function OpenFailure({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const t = useText();
  // 開き直すには、新しい URL が要る
  const denied = error.code === "token";
  return (
    <main className="message" role="alert">
      <h1>{t(denied ? "open.denied" : "open.failed")}</h1>
      <p>{visible(t.say(reasonOf(error)))}</p>
      {error.issues.length > 0 && (
        <ul>
          {error.issues.slice(0, 50).map((i) => (
            <li key={`${t.say(i.path)}:${t.say(i.message)}`}>
              <code>{t.say(i.path)}</code>: {t.say(i.message)}
            </li>
          ))}
          {error.issues.length > 50 && <li>{t("common.more", { count: error.issues.length - 50 })}</li>}
        </ul>
      )}
      {!denied && (
        <p className="actions">
          <button type="button" onClick={onRetry}>
            {t("open.retry")}
          </button>
          <a href="?open">{t("open.choose")}</a>
        </p>
      )}
    </main>
  );
}
