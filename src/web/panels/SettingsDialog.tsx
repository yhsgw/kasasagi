import { useState } from "react";
import { choiceLabel, dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { DATABASES, type Database, type Model } from "../../core/model.ts";
import type { Editing } from "../useDocument.ts";
import { Dialog, Labeled, optional, TextField } from "./fields.tsx";

export function SettingsDialog(props: Editing & { model: Model; onConvert(): void; onClose(): void }) {
  const { model, apply, attempt, onClose } = props;
  const [name, setName] = useState("");
  const [type, setType] = useState("");
  const { typeError, schema, domainExample } = dialectOf(model);
  const uses = (domain: string) =>
    model.tables.reduce((n, t) => n + t.columns.filter((c) => c.domain === domain).length, 0);
  return (
    <Dialog title="モデルの設定" onClose={onClose} wide>
      <div className="row">
        <Labeled label="モデルの名前">
          <TextField
            label="モデルの名前"
            value={model.name}
            onCommit={(v) => attempt((m) => edit.updateModelInfo(m, { name: v }))}
          />
        </Labeled>
        <Labeled label="DB の種類">
          <select
            aria-label="DB の種類"
            value={model.database}
            disabled={model.tables.length > 0 || model.domains.length > 0}
            title="テーブルと型ドメインがないときだけ変えられます"
            onChange={(e) => apply((m) => edit.chooseDatabase(m, e.target.value as Database))}
          >
            {DATABASES.map((d) => (
              <option key={d} value={d}>
                {choiceLabel(d)}
              </option>
            ))}
          </select>
        </Labeled>
        {model.tables.length > 0 && (
          <button type="button" onClick={props.onConvert}>
            別の DB の下書きを作る…
          </button>
        )}
        {schema && (
          <Labeled label={schema.label}>
            <TextField
              label={schema.label}
              value={model.schema}
              onCommit={(v) =>
                attempt((m) => edit.updateModelInfo(m, { schema: schema.required ? v : optional(v) }))
              }
            />
          </Labeled>
        )}
      </div>
      <h3>型ドメイン</h3>
      <p className="hint">型に名前を付けて使い回せます。DDL では、元の型に展開します。</p>
      <table className="grid">
        <thead>
          <tr>
            <th>名前</th>
            <th>型</th>
            <th>コメント</th>
            <th>使用数</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {model.domains.map((d, i) => {
            const update = (patch: Partial<typeof d>) =>
              attempt((m) => edit.updateDomain(m, d.name, { ...d, ...patch }));
            return (
              <tr key={i}>
                <td>
                  <TextField
                    label={`型ドメイン ${d.name} の名前`}
                    value={d.name}
                    onCommit={(v) => update({ name: v })}
                  />
                </td>
                <td>
                  <TextField
                    label={`型ドメイン ${d.name} の型`}
                    value={d.type}
                    problem={typeError(d.type)}
                    onCommit={(v) => update({ type: v })}
                  />
                </td>
                <td>
                  <TextField
                    label={`型ドメイン ${d.name} のコメント`}
                    value={d.comment}
                    onCommit={(v) => update({ comment: optional(v) })}
                  />
                </td>
                <td className="center">{uses(d.name)}</td>
                <td className="buttons">
                  <button
                    type="button"
                    className="danger"
                    aria-label={`型ドメイン ${d.name} を削除`}
                    title="使っているカラムには、元の型を直接書きます"
                    onClick={() => apply((m) => edit.deleteDomain(m, d.name))}
                  >
                    削除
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
          <span>新しい型ドメインの名前</span>
          <input type="text" value={name} placeholder="金額" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="labeled">
          <span>新しい型ドメインの型</span>
          <input
            type="text"
            value={type}
            placeholder={domainExample}
            onChange={(e) => setType(e.target.value)}
          />
        </label>
        <button type="submit">型ドメインを追加</button>
      </form>
    </Dialog>
  );
}
