import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import type { Item, Model } from "../../core/model.ts";
import { useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { Labeled, optional, TextField } from "./fields.tsx";
import { ColumnPicker } from "./KeysEditor.tsx";

/** データの分け方(パーティション)と並べ方(クラスタリング) */
export function StorageEditor({ model, table, apply, attempt }: Editing & { model: Model; table: Item }) {
  const t = useText();
  const { storage } = dialectOf(model);
  if (!storage) return null;
  return (
    <div className="keys">
      <section aria-label={t("term.partitioning")}>
        <h3>{t("term.partitioning")}</h3>
        <p className="hint">{t("storage.partitionHint")}</p>
        <Labeled label={t("storage.partitionBy")}>
          <TextField
            label={t("storage.partitionBy")}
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
      <section aria-label={t("term.clustering")}>
        <h3>{t("term.clustering")}</h3>
        <p className="hint">{t("storage.clusterHint", { max: storage.maxCluster })}</p>
        <div className="key-row">
          <ColumnPicker
            label={t("term.clustering")}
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
