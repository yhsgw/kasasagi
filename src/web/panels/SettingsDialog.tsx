import { useRef, useState } from "react";
import { choiceLabel, dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { DATABASES, type Database, type Model } from "../../core/model.ts";
import { inheritKey, useRowItems } from "../row-items.ts";
import { useLostRow } from "../rows.ts";
import { useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { Dialog, Labeled, optional, TextField } from "./fields.tsx";

export function SettingsDialog(props: Editing & { model: Model; onConvert(): void; onClose(): void }) {
  const t = useText();
  const { model, apply, attempt, onClose } = props;
  const [name, setName] = useState("");
  const [type, setType] = useState("");
  const { typeError, schema, domainExample } = dialectOf(model);
  const items = useRowItems(model.domains);
  const body = useRef<HTMLTableSectionElement>(null);
  useLostRow(body);
  const uses = (domain: string) =>
    model.tables.reduce((n, t) => n + t.columns.filter((c) => c.domain === domain).length, 0);
  return (
    <Dialog title={t("app.settings")} onClose={onClose} wide>
      <div className="row">
        <Labeled label={t("settings.name")}>
          <TextField
            label={t("settings.name")}
            value={model.name}
            onCommit={(v) => attempt((m) => edit.updateModelInfo(m, { name: v }))}
          />
        </Labeled>
        <Labeled label={t("settings.database")}>
          <select
            aria-label={t("settings.database")}
            value={model.database}
            disabled={model.tables.length > 0 || model.domains.length > 0}
            title={t("settings.databaseHint")}
            onChange={(e) => apply((m) => edit.chooseDatabase(m, e.target.value as Database))}
          >
            {DATABASES.map((d) => (
              <option key={d} value={d}>
                {t.say(choiceLabel(d))}
              </option>
            ))}
          </select>
        </Labeled>
        {model.tables.length > 0 && (
          <button type="button" onClick={props.onConvert}>
            {t("settings.convert")}
          </button>
        )}
        {schema && (
          <Labeled label={t.say(schema.label)}>
            <TextField
              label={t.say(schema.label)}
              value={model.schema}
              onCommit={(v) =>
                attempt((m) => edit.updateModelInfo(m, { schema: schema.required ? v : optional(v) }))
              }
            />
          </Labeled>
        )}
      </div>
      <h3>{t("settings.domains")}</h3>
      <p className="hint">{t("settings.domainHint")}</p>
      <table className="grid">
        <thead>
          <tr>
            <th>{t("settings.domainName")}</th>
            <th>{t("term.type")}</th>
            <th>{t("term.comment")}</th>
            <th>{t("settings.uses")}</th>
            <th>{t("term.actions")}</th>
          </tr>
        </thead>
        <tbody ref={body}>
          {model.domains.map((d, i) => {
            const update = (patch: Partial<typeof d>) =>
              attempt((m) => {
                const next = edit.updateDomain(m, d.name, { ...d, ...patch });
                inheritKey(d, next.domains[i]);
                return next;
              });
            return (
              <tr key={items[i]}>
                <td>
                  <TextField
                    label={t("settings.nameOf", { name: d.name })}
                    item={`${items[i]} name`}
                    value={d.name}
                    onCommit={(v) => update({ name: v })}
                  />
                </td>
                <td>
                  <TextField
                    label={t("settings.typeOf", { name: d.name })}
                    item={`${items[i]} type`}
                    value={d.type}
                    problem={typeError(d.type)}
                    onCommit={(v) => update({ type: v })}
                  />
                </td>
                <td>
                  <TextField
                    label={t("settings.commentOf", { name: d.name })}
                    item={`${items[i]} comment`}
                    value={d.comment}
                    onCommit={(v) => update({ comment: optional(v) })}
                  />
                </td>
                <td className="center">{uses(d.name)}</td>
                <td className="buttons">
                  <button
                    type="button"
                    className="danger"
                    aria-label={t("settings.deleteDomain", { name: d.name })}
                    title={t("settings.deleteHint")}
                    onClick={() => apply((m) => edit.deleteDomain(m, d.name))}
                  >
                    {t("common.delete")}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (apply((m) => edit.addDomain(m, { name: name.trim(), type: type.trim() }))) {
            setName("");
            setType("");
          }
        }}
      >
        <label className="labeled">
          <span>{t("settings.newName")}</span>
          <input
            type="text"
            value={name}
            placeholder={t("settings.nameExample")}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="labeled">
          <span>{t("settings.newType")}</span>
          <input
            type="text"
            value={type}
            placeholder={domainExample}
            onChange={(e) => setType(e.target.value)}
          />
        </label>
        <button type="submit">{t("settings.addDomain")}</button>
      </form>
    </Dialog>
  );
}
