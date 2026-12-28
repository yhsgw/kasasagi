import { useState } from "react";
import { choiceLabel } from "../../core/dialects/index.ts";
import { DATABASES, type Database } from "../../core/model.ts";
import { useText } from "../text.tsx";
import { Dialog } from "./fields.tsx";

/** 新しいモデルの DB の種類を選ぶ。閉じたときは、はじめの値のまま進む */
export function DatabaseDialog(props: { initial: Database; onDecide(database: Database): void }) {
  const t = useText();
  const [database, setDatabase] = useState(props.initial);
  return (
    <Dialog title={t("database.title")} onClose={() => props.onDecide(props.initial)}>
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
            {t.say(choiceLabel(d))}
          </label>
        ))}
        <p className="hint">{t("database.hint")}</p>
        <div className="actions">
          <button type="submit" className="primary">
            {t("database.start")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
