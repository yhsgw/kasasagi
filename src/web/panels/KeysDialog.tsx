import { Dialog } from "./fields.tsx";

const KEYS: [string, [string, string][]][] = [
  [
    "どこでも",
    [
      ["Ctrl+K", "テーブルとカラムを探す"],
      ["Alt+← / Alt+→", "見ていたテーブルへ戻る / 進む(文字の欄を除く)"],
      ["Ctrl+Z / Ctrl+Shift+Z", "元に戻す / やり直す"],
      ["Ctrl+S", "保存する"],
      ["Ctrl+O", "別のモデルを開く、新しく作る"],
      ["Esc", "1 段ずつ戻る(打ちかけの文字、編集欄、選択)"],
      ["Alt+Shift+↑ / ↓", "編集欄を高くする / 低くする"],
    ],
  ],
  [
    "図",
    [
      ["N", "テーブルを追加する"],
      ["V", "ビューを追加する"],
      ["Enter", "選んだテーブルかビューの編集欄に入る"],
      ["Delete", "選んだものを削除する"],
      ["Shift+1 / Shift+2", "全体 / 選んだテーブルを表示する"],
      ["Ctrl+A", "すべてのテーブルとビューを選ぶ"],
      ["?", "この一覧を出す"],
    ],
  ],
  [
    "カラムの表",
    [
      ["Enter / Shift+Enter", "確定して、下 / 上の行へ移る"],
      ["↑ / ↓", "上 / 下の行へ移る"],
      ["Alt+↑ / Alt+↓", "行を動かす"],
      ["Ctrl+Enter", "今の行の下に差し込む"],
    ],
  ],
  [
    "比べた結果の一覧",
    [
      ["↑ / ↓", "違いを選び、図で見せる"],
      ["Space", "取り入れるものに選ぶ / 外す(DB やファイルと比べたとき)"],
      ["Home / End / PageUp / PageDown", "最初 / 最後 / 1 画面前 / 1 画面後の違いを選ぶ"],
      ["Enter", "図のテーブルへ移る"],
      ["Esc", "一覧を開いたまま、図へ戻る"],
    ],
  ],
  [
    "モデルを開く画面",
    [
      ["↑ / ↓ / Home / End", "前 / 次 / 最初 / 最後のものを選ぶ"],
      ["Enter", "フォルダの中を見る、モデルを開く"],
      ["Backspace", "上のフォルダへ移る"],
    ],
  ],
  ["ビューの SELECT 文", [["Ctrl+Enter", "欄に残ったまま、書いた文を確定する"]]],
];

export function KeysDialog({ onClose }: { onClose(): void }) {
  return (
    <Dialog title="キーの一覧" onClose={onClose}>
      {KEYS.map(([place, keys]) => (
        <section key={place}>
          <h3>{place}</h3>
          <dl className="keys">
            {keys.map(([key, what]) => (
              <div key={key}>
                <dt>
                  <kbd>{key}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className="hint">macOS では、Ctrl を Cmd、Alt を Option に読み替えてください。</p>
    </Dialog>
  );
}
