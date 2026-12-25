import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import type { Model, Table } from "../../core/model.ts";
import type { Editing } from "../useDocument.ts";
import { Labeled, optional, TextField } from "./fields.tsx";
import { ColumnPicker } from "./KeysEditor.tsx";

/** データの分け方(パーティション)と並べ方(クラスタリング) */
export function StorageEditor({ model, table, apply, attempt }: Editing & { model: Model; table: Table }) {
  const { storage } = dialectOf(model);
  if (!storage) return null;
  return (
    <div className="keys">
      <section aria-label="パーティション">
        <h3>パーティション</h3>
        <p className="hint">
          日付や番号でデータを分けます。問い合わせで絞り込むと、読む量と費用が減ります。空欄なら分けません。
        </p>
        <Labeled label="PARTITION BY の式">
          <TextField
            label="PARTITION BY の式"
            value={table.partitionBy}
            list="partitions"
            placeholder="DATE(created_at)"
            onCommit={(v) =>
              attempt((m) => edit.updateStorage(m, table.name, { partitionBy: optional(v)?.trim() }))
            }
          />
        </Labeled>
        <datalist id="partitions">
          {storage.examples(model, table).map((e) => (
            <option key={e} value={e} />
          ))}
        </datalist>
      </section>
      <section aria-label="クラスタリング">
        <h3>クラスタリング</h3>
        <p className="hint">
          よく絞り込むカラムから順に、{storage.maxCluster} つまで選べます。並び順に意味があります。
        </p>
        <div className="key-row">
          <ColumnPicker
            label="クラスタリング"
            table={table}
            columns={(table.clusterBy ?? []).map((name) => ({ name }))}
            max={storage.maxCluster}
            optional
            onChange={(columns) =>
              apply((m) =>
                edit.updateStorage(m, table.name, {
                  clusterBy: columns.length > 0 ? columns.map((c) => c.name) : undefined,
                }),
              )
            }
          />
        </div>
      </section>
    </div>
  );
}
