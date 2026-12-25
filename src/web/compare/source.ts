import type { Other } from "../../core/compare/evaluate.ts";

/** 比べる相手 */
export type Source =
  | { kind: "opened" | "saved" }
  | {
      kind: "database" | "file";
      other: Other;
      /** 読み終えた時刻 */
      readAt: Date;
      /**
       * もう一度読む。接続情報は、この関数の中にだけあり、比べる画面を閉じると消える。
       * ファイルは、選び直してもらうので持たない
       */
      reload?: () => Promise<Other>;
    };
