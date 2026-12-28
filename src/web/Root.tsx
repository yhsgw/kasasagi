// 開くモデルを決める。1 つのタブで扱うモデルは、閉じるまで 1 つ。ほかのモデルへ移るときは、いつもページごと移るので、
// 保存していない編集があれば、ブラウザが閉じる前に確かめる。
import { useCallback, useEffect, useState } from "react";
import { App } from "./App.tsx";
import { type ApiError, loadStart, onEnter, type Start } from "./api.ts";
import { OpenFailure } from "./panels/OpenFailure.tsx";
import { StartPage } from "./panels/StartPage.tsx";
import { nameTab } from "./tabs.ts";
import { useText } from "./text.tsx";

type State = { model: string } | { start: Start; turn: number } | { error: ApiError } | undefined;

const query = new URLSearchParams(location.search);
/** ?model=<番号> はそのモデル、?open は選ぶ画面。どちらもなければ、起動のときに渡したもので決まる */
const wanted = query.get("model");
// 別のモデルを見ていたタブの名前が残っていると、ほかのタブから取り違えて見つけられてしまう
nameTab(wanted ?? undefined);

/** 出し直すたびに変わる番号 */
let turn = 0;

export function Root() {
  const t = useText();
  const [state, setState] = useState<State>(wanted ? { model: wanted } : undefined);
  const decide = useCallback(() => {
    loadStart().then(
      (start) =>
        setState(
          start.open !== undefined && !query.has("open") ? { model: start.open } : { start, turn: ++turn },
        ),
      (error: ApiError) => setState({ error }),
    );
  }, []);
  // モデルを開いたタブは、最後までそのモデルのまま。ほかの画面では、新しい URL を貼られたら、出し直す
  const settled = state !== undefined && "model" in state;
  useEffect(() => {
    if (settled) return;
    decide();
    return onEnter(decide);
  }, [settled, decide]);

  if (!state) return <main className="message">{t("common.loading")}</main>;
  if ("model" in state) return <App id={state.model} />;
  if ("start" in state) return <StartPage key={state.turn} start={state.start} />;
  return <OpenFailure error={state.error} onRetry={decide} />;
}
