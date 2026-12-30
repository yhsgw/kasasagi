// 設計の誤りの、場所、本文、符号。文を切り分けたり、文どうしを比べたりしなくて済むように、分けて持つ。
import type { Language } from "../i18n/languages.ts";
import { type Message, message, translator } from "../i18n/message.ts";
import type { Path } from "./place.ts";

/** 誤りの中身を表す符号と値。中身が同じなら、いつも同じになる */
export type IssueId = readonly [code: string, ...values: (string | number)[]];

/** 理由の文と、その符号 */
export interface Problem {
  id: IssueId;
  text: Message;
}

export type IssueSeverity = "error" | "warning";
interface IssueBase {
  /** error は DDL が失敗するもの、warning は通るが確認したほうがよいもの */
  severity: IssueSeverity;
  /** テーブルかビューの名前 */
  table?: string;
  /** relationKey の値 */
  relation?: string;
}

/** 文にしたあとの誤り */
export interface DesignIssue extends IssueBase {
  message: string;
}

export interface FoundIssue extends IssueBase {
  /** 文の前に付ける場所。テーブル、カラムの順 */
  path: readonly string[];
  /** 場所を除いた本文 */
  text: Message;
  /** PostgreSQL では必ず入る。変更用の SQL を作るときに使う */
  id?: IssueId | undefined;
  /** 誤りのある場所。テーブル、ビュー、リレーションから見たもの。なければ、path と文の種類で決まる */
  spot?: Path | undefined;
}

type Where = Pick<IssueBase, "table" | "relation">;
type Rest = [path?: readonly string[], spot?: Path];
export type Add = (severity: IssueSeverity, text: Message, id?: IssueId, ...rest: Rest) => void;
/** 符号を欠かせないところで使う */
export type AddWithId = (severity: IssueSeverity, text: Message, id: IssueId, ...rest: Rest) => void;

/** name は、文のはじめに付ける、テーブル、ビュー、リレーションの名前 */
export const adder =
  (issues: FoundIssue[], where: Where, name?: string): Add =>
  (severity, text, id, path = [], spot) => {
    const full = name === undefined ? path : [name, ...path];
    issues.push({ severity, ...where, path: full, text, id, spot });
  };

/** 場所を前に付けた文 */
export const placed = (path: readonly string[], text: Message): Message =>
  path.length === 0 ? text : message("common.at", { place: path.join(": "), text });

/** 画面とコマンドの結果に出す形にする */
export function writeIssue(found: FoundIssue, language: Language): DesignIssue {
  const { path, text, id: _, spot: __, ...issue } = found;
  return { ...issue, message: translator(language).say(placed(path, text)) };
}

/** 場所を 1 つ深くする */
export const within =
  (add: Add, name: string): Add =>
  (severity, text, id, path = [], spot) =>
    add(severity, text, id, [name, ...path], spot);

/** 誤りの場所を決めて出す。符号を使わない DB で使う */
export const placing =
  (add: Add) =>
  (severity: IssueSeverity, text: Message, ...spot: Path): void =>
    add(severity, text, undefined, undefined, spot);
