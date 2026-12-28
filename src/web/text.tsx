// 画面の言語と、文を出すための部品。
import { createContext, Fragment, type ReactNode, useContext } from "react";
import { LANGUAGE } from "../i18n/languages.ts";
import { type Key, type Message, type NamesOf, pieces, type Text, translator } from "../i18n/message.ts";

export const LanguageContext = createContext(LANGUAGE);

/** 画面の言語で文にする関数 */
export const useText = () => translator(useContext(LanguageContext));

/** 文の途中に、太字、リンク、入力欄などを入れる。訳にはタグを書けないので、場所だけが訳で決まる */
export function Rich<K extends Key>({ text, ...values }: { text: K } & { [N in NamesOf<K>]: ReactNode }) {
  const t = useText();
  const given = values as Readonly<Record<string, ReactNode>>;
  const count = given.count;
  return pieces(t.language, text, typeof count === "number" ? count : undefined).map((piece, i) => {
    if (i % 2 === 0) return piece;
    const value = given[piece];
    return <Fragment key={i}>{typeof value === "number" ? t.number(value) : value}</Fragment>;
  });
}

/** 画面に出す文を持つエラー */
export class TextError extends Error {
  readonly text: Text;
  constructor(text: Text) {
    super(typeof text === "string" ? text : text.key);
    this.name = "TextError";
    this.text = text;
  }
}

/** 失敗の理由 */
export const reasonOf = (e: unknown): Text => (e instanceof TextError ? e.text : (e as Error).message);
export type { Message, Text };
