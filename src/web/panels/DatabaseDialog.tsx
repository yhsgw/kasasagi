import { useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import { DATABASES, type Database } from "../../core/model.ts";
import { Dialog } from "./fields.tsx";

/** 新しいモデルの DB の種類を選ぶ。閉じたときは、はじめの値のまま進む */
export function DatabaseDialog(props: { initial: Database; onDecide(database: Database): void }) {
  const [database, setDatabase] = useState(props.initial);
  return (
    <Dialog title="どの DB のモデルを作りますか" onClose={() => props.onDecide(props.initial)}>
      <form
        className="databases"
        onSubmit={(e) => {
          e.preventDefault();
          props.onDecide(database);
        }}
      >
        {DATABASES.map((d) => (
          <label key={d}>
            <input
              type="radio"
              name="database"
              checked={d === database}
              // 開いてすぐ、矢印キーで選び、Enter で進めるようにする
              autoFocus={d === props.initial}
              onChange={() => setDatabase(d)}
            />
            {dialectOf({ database: d }).label}
          </label>
        ))}
        <p className="hint">
          使える型と DDL が決まります。テーブルを作るまでは、「モデルの設定」で変えられます。
        </p>
        <div className="actions">
          <button type="submit" className="primary">
            始める
          </button>
        </div>
      </form>
    </Dialog>
  );
}
