import { visible } from "../../core/compare/safe-text.ts";
import type { ApiError } from "../api.ts";

/** モデルも一覧も出せないときの画面 */
export function OpenFailure({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  // 開き直すには、新しい URL が要る
  const denied = error.code === "token";
  return (
    <main className="message" role="alert">
      <h1>{denied ? "この URL からは開けません" : "ファイルを開けませんでした"}</h1>
      <p>{visible(error.message)}</p>
      {error.issues.length > 0 && (
        <ul>
          {error.issues.slice(0, 50).map((i) => (
            <li key={`${i.path}:${i.message}`}>
              <code>{i.path}</code>: {i.message}
            </li>
          ))}
          {error.issues.length > 50 && <li>ほか {error.issues.length - 50} 件</li>}
        </ul>
      )}
      {!denied && (
        <p className="actions">
          <button type="button" onClick={onRetry}>
            もう一度開く
          </button>
          <a href="?open">ほかのモデルを選ぶ</a>
        </p>
      )}
    </main>
  );
}
