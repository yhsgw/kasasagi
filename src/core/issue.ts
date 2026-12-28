// 設計の誤りの、場所、本文、符号。文を切り分けたり、文どうしを比べたりしなくて済むように、分けて持つ。

/** 誤りの中身を表す符号と値。中身が同じなら、いつも同じになる */
export type IssueId = readonly [code: string, ...values: (string | number)[]];

/** 理由の文と、その符号 */
export interface Problem {
  id: IssueId;
  text: string;
}

export interface DesignIssue {
  /** error は DDL が失敗するもの、warning は通るが確認したほうがよいもの */
  severity: "error" | "warning";
  message: string;
  /** テーブルかビューの名前 */
  table?: string;
  /** relationKey の値 */
  relation?: string;
}

export interface FoundIssue extends DesignIssue {
  /** 文の前に付ける場所。テーブル、カラムの順 */
  path: readonly string[];
  /** 場所を除いた本文 */
  text: string;
  /** PostgreSQL では必ず入る。変更用の SQL を作るときに使う */
  id?: IssueId | undefined;
}

type Severity = DesignIssue["severity"];
export type Add = (severity: Severity, text: string, id?: IssueId, path?: readonly string[]) => void;
/** 符号を欠かせないところで使う */
export type AddWithId = (severity: Severity, text: string, id: IssueId, path?: readonly string[]) => void;

/** name は、文のはじめに付ける、テーブル、ビュー、リレーションの名前 */
export const adder =
  (issues: FoundIssue[], where: Pick<DesignIssue, "table" | "relation">, name?: string): Add =>
  (severity, text, id, path = []) => {
    const full = name === undefined ? path : [name, ...path];
    issues.push({ severity, ...where, message: [...full, text].join(": "), path: full, text, id });
  };

/** 場所を 1 つ深くする */
export const within =
  (add: Add, name: string): Add =>
  (severity, text, id, path = []) =>
    add(severity, text, id, [name, ...path]);
