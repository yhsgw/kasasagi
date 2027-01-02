// DDL に含まれない、取り込めなかった定義の一覧。1 件ずつ、対応済みの印を付けられる。
import { useEffect, useRef, useState } from "react";
import { noteText } from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import type { Model } from "../../core/model.ts";
import {
  describeItem,
  type NotImported,
  type NotImportedItem,
  ownersOf,
  placeOf,
  splitUnchecked,
  summarize,
} from "../../core/not-imported.ts";
import { useText } from "../text.tsx";
import type { RecordState } from "../useRecord.ts";

/** 一度に出す件数。DDL の先頭には、すべて入る */
const SHOWN = 200;

export function NotIncluded(props: {
  record: RecordState;
  model: Model;
  /** 保存していない変更がある */
  dirty: boolean;
}) {
  const { record } = props;
  const t = useText();
  if (record.unread !== undefined)
    return (
      <p className="problem" role="alert">
        {t.say(record.unread)}
      </p>
    );
  const { found } = record;
  if (!found || found.notImported.length === 0) return null;
  return <List {...props} found={found} />;
}

function List(props: Parameters<typeof NotIncluded>[0] & { found: NotImported }) {
  const { record, model, found, dirty } = props;
  const t = useText();
  const { open: all, handled, elsewhere } = summarize(found, model);
  const { missing: open, unchecked } = splitUnchecked(all);
  const [isShown, setShown] = useState(false);
  const section = useRef<HTMLElement>(null);
  /** 印を付けると行がなくなるので、次の行のボタンへ移る */
  const [moving, setMoving] = useState<number>();
  useEffect(() => {
    if (moving === undefined) return;
    setMoving(undefined);
    const buttons = [...(section.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    (buttons[Math.min(moving, buttons.length - 1)] ?? section.current)?.focus();
  }, [moving]);
  const act = async (button: HTMLElement, change: Parameters<RecordState["change"]>[0]) => {
    const at = [...(section.current?.querySelectorAll("button") ?? [])].indexOf(button as HTMLButtonElement);
    if (await record.change(change)) setMoving(at);
  };
  const row = (item: NotImportedItem) => {
    const { name, imported } = placeOf(item, found.database);
    // 調べていないものは、見出しの下に並べるので、種類を繰り返さない。対応済みの一覧では、ほかのものと混ざる
    const isPlain = item.code === "notChecked" && !item.handled;
    const kind = isPlain ? "" : `${t.say(noteText({ ...item, review: true }).kind)} `;
    const label = `${kind}${visible(t.say(name))}`;
    return (
      <li key={item.id}>
        <span>
          <code>{label}</code>
          {imported !== undefined && ` ${t("ddl.importedAs", { name: visible(imported) })}`}
          {describeItem(item).map((detail, i) => (
            <span key={i}> {t.say(detail)}</span>
          ))}
        </span>
        {!record.pending && (
          <button
            type="button"
            aria-label={t(item.handled ? "ddl.unhandleRow" : "ddl.handleRow", { name: label })}
            disabled={record.busy}
            onClick={(e) => void act(e.currentTarget, { id: item.id, handled: !item.handled })}
          >
            {t(item.handled ? "ddl.unhandle" : "ddl.handle")}
          </button>
        )}
      </li>
    );
  };
  return (
    <section ref={section} tabIndex={-1} className="not-included" aria-label={t("ddl.missing")}>
      <h3>{t("ddl.missingCount", { count: open.length })}</h3>
      {open.length > 0 && <p className="hint">{t("ddl.missingHint")}</p>}
      {open.length > 0 && found.database !== model.database && (
        <p className="hint">{t("ddl.missingConverted", { database: dialectOf(found).label })}</p>
      )}
      {record.pending && <p className="hint">{t("ddl.handleLater")}</p>}
      {record.problem !== undefined && (
        <p className="problem" role="alert">
          {t.say(record.problem)}
        </p>
      )}
      {open.length > 0 && (
        <ul>
          {open.slice(0, SHOWN).map(row)}
          {open.length > SHOWN && <li>{t("common.more", { count: open.length - SHOWN })}</li>}
        </ul>
      )}
      {unchecked.length > 0 && (
        <>
          <h3>{t("ddl.uncheckedCount", { count: unchecked.length })}</h3>
          <p className="hint">{t("ddl.uncheckedHint")}</p>
          <ul>{unchecked.slice(0, SHOWN).map(row)}</ul>
        </>
      )}
      {elsewhere.length > 0 && (
        <p>
          {t("ddl.missingElsewhere", {
            count: elsewhere.length,
            names: ownersOf(elsewhere).map(visible),
          })}{" "}
          <button
            type="button"
            disabled={record.busy || dirty}
            title={dirty ? t("ddl.forgetLater") : undefined}
            onClick={(e) => void act(e.currentTarget, { forget: elsewhere.map((i) => i.id) })}
          >
            {t("ddl.forget")}
          </button>
        </p>
      )}
      {handled.length > 0 && (
        <button type="button" aria-expanded={isShown} onClick={() => setShown(!isShown)}>
          {t(isShown ? "ddl.hideHandled" : "ddl.showHandled", { count: handled.length })}
        </button>
      )}
      {isShown && handled.length > 0 && (
        <ul aria-label={t("ddl.handled")}>{handled.slice(0, SHOWN).map(row)}</ul>
      )}
    </section>
  );
}
