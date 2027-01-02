// 文を、鍵と値の組で持ち、出すときに初めて、その言語の文字にする。
// 訳のファイルに書けるのは、文字列と、数で変わる文の組だけ。値の場所は {名前} で示す。
import type { ja } from "./ja.ts";
import { type Language, TEXTS } from "./languages.ts";

export type Key = keyof typeof ja;

/** 数で変わる文の組。どれを使うかは、値の count と、言語の決まりで選ぶ */
type Plural = { readonly other: string } & {
  readonly [P in Exclude<Intl.LDMLPluralRule, "other">]?: string;
};
export type Texts = Record<Key, string | Plural>;

type Names<S extends string> = S extends `${string}{${infer N}}${infer Rest}` ? N | Names<Rest> : never;
/** その文に要る値の名前。日本語の文から決まる */
export type NamesOf<K extends Key> = Names<(typeof ja)[K]>;

/** DB やファイルから来た値。地の文と分けたまま、出すところまで運ぶ */
export interface Code {
  readonly code: Text;
}
/** 並びは、言語に合わせて「A、B、C」や "A, B, and C" にする */
export type Value = string | number | Message | Each | Code | readonly (string | Message | Each | Code)[];
export type Params<K extends Key> = { readonly [N in NamesOf<K>]: N extends "count" ? number : Value };
/** 値の要らない文。見出しや項目の名前に使う */
export type PlainKey = { [K in Key]: [NamesOf<K>] extends [never] ? K : never }[Key];
export type Args<K extends Key> = [NamesOf<K>] extends [never] ? [] : [params: Params<K>];

declare const checked: unique symbol;
/**
 * まだ文にしていない文。鍵に合う値がそろっているかは message() の引数で調べるので、ほかの作り方はできない。
 * 鍵ごとの型を並べる形にすると、鍵が 1,000 を超えたところで型検査が扱えなくなる
 */
export interface Message {
  readonly [checked]: true;
  readonly key: Key;
  readonly params?: Readonly<Record<string, Value>>;
}
/** 言語ごとに、できあがった文。訳をほかの部品が持っているときに使う */
export interface Each {
  readonly each: Readonly<Partial<Record<Language, string>>>;
}
/** string は、DB や OS が返した文など、訳さない文 */
export type Text = string | Message | Each;

export const message = <K extends Key>(key: K, ...[params]: Args<K>): Message =>
  (params === undefined ? { key } : { key, params }) as unknown as Message;

/** 終わりの点のない文を、続けて書く */
export const sentences = (first: Text, ...rest: readonly Text[]): Text =>
  rest.reduce((before, after) => message("common.sentences", { before, after }), first);
/** 終わりの点まである文を、続けて書く */
export const paragraph = (first: Text, ...rest: readonly Text[]): Text =>
  rest.reduce((before, after) => message("common.paragraph", { before, after }), first);

/** 画面かコマンドに出す文を持つエラー。Error としての message は、開発者が見るためのもので、利用者には出さない */
export class TextError extends Error {
  override name = "TextError";
  readonly text: Text;
  constructor(text: Text) {
    super(translator("ja").say(text));
    this.text = text;
  }
}

const plurals = new Map<Language, Intl.PluralRules>();
function pluralOf(language: Language, count: number): Intl.LDMLPluralRule {
  const rules = plurals.get(language) ?? new Intl.PluralRules(language);
  plurals.set(language, rules);
  return rules.select(count);
}

/** 訳の文を、値の場所で分ける。奇数番目が値の名前。値を入れる前に分けるので、値の中の {名前} は置き換わらない */
export function pieces(language: Language, key: Key, count = 0): string[] {
  const texts: Partial<Texts> = TEXTS[language];
  const found = texts[key] ?? TEXTS.en[key];
  const text = typeof found === "string" ? found : (found[pluralOf(language, count)] ?? found.other);
  return text.split(/\{(\w+)\}/);
}

/** その文に要る値の名前 */
export const namesOf = (key: Key): string[] => [...new Set(pieces("ja", key).filter((_, i) => i % 2 === 1))];

/** できあがった地の文と値。値は、画面でも端末でも、文字としてだけ出す */
export type Part = string | { readonly code: string };

export interface Translator {
  <K extends Key>(key: K, ...args: Args<K>): string;
  /** 持っていた文を、文字にする */
  say(text: Text | Code): string;
  /** 文字にして、地の文と値に分ける */
  parts(text: Text | Code): Part[];
  list(items: readonly string[]): string;
  number(value: number): string;
  time(value: Date): string;
  /** 日付と、分までの時刻 */
  dateTime(value: Date): string;
  language: Language;
}

function createTranslator(language: Language): Translator {
  // 桁の区切りは付けない。id や版の番号と同じ書き方で読めるようにする
  const numbers = new Intl.NumberFormat(language, { useGrouping: false });
  const lists = new Intl.ListFormat(language);
  const partsOf = (value: Value): Part[] => {
    if (typeof value === "string") return value === "" ? [] : [value];
    if (typeof value === "number") return [numbers.format(value)];
    if ("code" in value) return [{ code: say(value.code) }];
    if ("each" in value) return partsOf(value.each[language] ?? value.each.en ?? "");
    if (!("key" in value)) {
      const items = value.map(partsOf);
      let at = 0;
      return lists
        .formatToParts(items.map(() => "-"))
        .flatMap((p) => (p.type === "element" ? (items[at++] ?? []) : [p.value]));
    }
    const params = (value.params ?? {}) as Readonly<Record<string, Value>>;
    return pieces(language, value.key, params.count as number | undefined).flatMap((piece, i) =>
      partsOf(i % 2 === 0 ? piece : (params[piece] ?? "")),
    );
  };
  const say = (text: Text | Code): string =>
    typeof text === "string"
      ? text
      : partsOf(text)
          .map((p) => (typeof p === "string" ? p : p.code))
          .join("");
  return Object.assign(<K extends Key>(key: K, ...args: Args<K>) => say(message(key, ...args)), {
    say,
    parts: partsOf,
    list: (items: readonly string[]) => lists.format(items),
    number: (value: number) => numbers.format(value),
    time: (value: Date) => value.toLocaleTimeString(language),
    dateTime: (value: Date) => value.toLocaleString(language, { dateStyle: "medium", timeStyle: "short" }),
    language,
  });
}

const translators = new Map<Language, Translator>();
/** その言語で文にする関数。同じ言語なら、いつも同じものを返す */
export function translator(language: Language): Translator {
  const found = translators.get(language) ?? createTranslator(language);
  translators.set(language, found);
  return found;
}
