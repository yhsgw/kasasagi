// リレーションの編集欄を確かめるための、モデルと操作。
import type { Page } from "@playwright/test";
import type { Model } from "../../src/core/model.ts";

/** 図の線を選んで、編集欄を開く。線の位置は図の配置で変わるので、線そのものに押したことを伝える */
export const openRelation = (page: Page, name: string): Promise<void> =>
  page.locator(`[data-relation="${name}"] path`).first().dispatchEvent("click", { bubbles: true });

/**
 * shop の例に、複合の外部キーを持つテーブルを足す。
 * order_id は主キーのカラム、customer_id はほかの外部キーでも使う、必須でないカラム
 */
export function composite(model: Model): Model {
  const english = model.tables.some((t) => t.logicalName === "Orders");
  const say = (ja: string, en: string) => (english ? en : ja);
  return {
    ...model,
    tables: [
      ...model.tables.map((t) =>
        t.name === "orders"
          ? { ...t, uniques: [{ name: "orders_id_customer_id_key", columns: ["id", "customer_id"] }] }
          : t,
      ),
      {
        name: "shipments",
        logicalName: say("出荷", "Shipments"),
        columns: [
          { name: "order_id", logicalName: say("注文ID", "Order ID"), type: "bigint", notNull: true },
          { name: "line_no", logicalName: say("行番号", "Line number"), type: "integer", notNull: true },
          { name: "customer_id", logicalName: say("顧客ID", "Customer ID"), type: "bigint" },
        ],
        primaryKey: { columns: ["order_id", "line_no"] },
      },
    ],
    relations: [
      ...model.relations,
      {
        name: "shipments_customer_id_fkey",
        parent: { table: "customers", columns: ["id"] },
        child: { table: "shipments", columns: ["customer_id"] },
        childCardinality: "0..n",
      },
      {
        name: "shipments_order_fkey",
        parent: { table: "orders", columns: ["id", "customer_id"] },
        child: { table: "shipments", columns: ["order_id", "customer_id"] },
        childCardinality: "0..n",
      },
      {
        name: "shipments_order_only_fkey",
        parent: { table: "orders", columns: ["id"] },
        child: { table: "shipments", columns: ["order_id"] },
        childCardinality: "0..n",
      },
    ],
    layout: { ...model.layout, shipments: { x: 760, y: 80 } },
  };
}
