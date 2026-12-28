import { useEffect, useRef, useState } from "react";
import { type Other, refusal } from "../../core/compare/evaluate.ts";
import { dialectOf } from "../../core/dialects/index.ts";
import type { Model } from "../../core/model.ts";
import { type Text, TextError } from "../../i18n/message.ts";
import { ApiError, importModel, readOther } from "../api.ts";
import { Dialog } from "../panels/fields.tsx";
import { ConnectionFields, FileFields, WayToRead } from "../panels/SourceFields.tsx";
import { reasonOf, useText } from "../text.tsx";
import type { Source } from "./source.ts";

type Kind = Source["kind"];

/** 比べる相手を選ぶ */
export function CompareDialog(props: {
  model: Model;
  initial: Kind;
  onCompare(source: Source): void;
  onClose(): void;
}) {
  const { model } = props;
  const t = useText();
  const { database, name } = model;
  const { importing } = dialectOf(model);
  const [kind, setKind] = useState<Kind>(props.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: Text; issues: ApiError["issues"] }>();

  /** 読んでいる間に閉じたら、比べない */
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const load = async (kind: "database" | "file", read: () => Promise<Other>) => {
    setBusy(true);
    setError(undefined);
    try {
      const other = await read();
      if (!open.current) return;
      const refused = refusal(other);
      if (refused !== undefined) throw new TextError(refused);
      props.onCompare({
        ...{ kind, other, readAt: new Date() },
        ...(kind === "database" ? { reload: read } : {}),
      });
    } catch (e) {
      setError({ text: reasonOf(e), issues: e instanceof ApiError ? e.issues : [] });
      setBusy(false);
    }
  };

  const footer = (
    <>
      {error && (
        <div className="problem" role="alert">
          {t.say(error.text)}
          {error.issues.slice(0, 5).map((i) => (
            <div key={`${t.say(i.path)}:${t.say(i.message)}`}>
              <code>{t.say(i.path)}</code>: {t.say(i.message)}
            </div>
          ))}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {t(busy ? "common.reading" : "app.compare")}
        </button>
      </div>
    </>
  );
  const choice = (value: Kind, label: string) => (
    <label>
      <input
        type="radio"
        name="compare-with"
        checked={kind === value}
        disabled={busy}
        // showModal は autofocus の付いた要素にフォーカスを置く
        ref={(e) => {
          e?.toggleAttribute("autofocus", value === props.initial);
        }}
        onChange={() => {
          setKind(value);
          setError(undefined);
        }}
      />
      {label}
    </label>
  );
  return (
    <Dialog title={t("app.compare")} onClose={props.onClose}>
      <fieldset className="databases plain" aria-label={t("compare.with")}>
        {choice("opened", t("compare.opened"))}
        {choice("saved", t("compare.saved"))}
        {importing.connection && choice("database", t("compare.database"))}
        {choice("file", t(importing.file ? "compare.fileOrDump" : "compare.file"))}
      </fieldset>
      {(kind === "opened" || kind === "saved") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            props.onCompare({ kind });
          }}
        >
          {footer}
        </form>
      )}
      {kind === "database" && importing.connection && (
        <ConnectionFields
          model={model}
          connection={importing.connection}
          onSubmit={(form, schema) =>
            void load("database", async () => {
              const found = await importModel(database, form, schema, name);
              return {
                ...found,
                theirs: { kind: "database", database, ...(importing.connection?.schema ? { schema } : {}) },
              };
            })
          }
          footer={footer}
        />
      )}
      {kind === "file" && (
        <FileFields
          multiple={importing.file?.multiple ?? false}
          onSubmit={(files) => void load("file", () => readOther(database, files, name))}
          footer={footer}
        >
          <p className="hint">{t("compare.fileHint")}</p>
          {importing.file && (
            <details>
              <summary>{t("compare.dumpHint")}</summary>
              <WayToRead file={importing.file} />
            </details>
          )}
        </FileFields>
      )}
    </Dialog>
  );
}
