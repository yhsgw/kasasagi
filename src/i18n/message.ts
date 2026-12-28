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

/** 並びは、言語に合わせて「A、B、C」や "A, B, and C" にする */
export type Value = string | number | Message | readonly (string | Message)[];
export type Params<K extends Key> = { readonly [N in NamesOf<K>]: N extends "count" ? number : Value };
/** 値の要らない文。見出しや項目の名前に使う */
export type PlainKey = { [K in Key]: [NamesOf<K>] extends [never] ? K : never }[Key];
export type Args<K extends Key> = [NamesOf<K>] extends [never] ? [] : [params: Params<K>];

/** まだ文にしていない文 */
export type Message = {
  [K in Key]: {
    readonly key: K;
    readonly params?: [NamesOf<K>] extends [never] ? undefined : Params<K>;
  };
}[Key];
/** string は、まだ鍵で返さないところから来た、できあがった文 */
export type Text = string | Message;

export const message = <K extends Key>(key: K, ...[params]: Args<K>): Message =>
  (params === undefined ? { key } : { key, params }) as Message;

/** 文を続けて書く */
export const sentences = (first: Text, ...rest: readonly Text[]): Text =>
  rest.reduce((before, after) => message("common.sentences", { before, after }), first);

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

export interface Translator {
  <K extends Key>(key: K, ...args: Args<K>): string;
  /** 持っていた文を、文字にする */
  say(text: Text): string;
  list(items: readonly string[]): string;
  number(value: number): string;
  time(value: Date): string;
  language: Language;
}

function createTranslator(language: Language): Translator {
  // 桁の区切りは付けない。id や版の番号と同じ書き方で読めるようにする
  const numbers = new Intl.NumberFormat(language, { useGrouping: false });
  const lists = new Intl.ListFormat(language);
  const write = (value: Value): string => {
    if (typeof value === "string") return value;
    if (typeof value === "number") return numbers.format(value);
    return "key" in value ? say(value) : lists.format(value.map(write));
  };
  const say = (text: Text): string => {
    if (typeof text === "string") return text;
    const params = (text.params ?? {}) as Readonly<Record<string, Value>>;
    return pieces(language, text.key, params.count as number | undefined)
      .map((piece, i) => (i % 2 === 0 ? piece : write(params[piece] ?? "")))
      .join("");
  };
  return Object.assign(<K extends Key>(key: K, ...args: Args<K>) => say(message(key, ...args)), {
    say,
    list: (items: readonly string[]) => lists.format(items),
    number: (value: number) => numbers.format(value),
    time: (value: Date) => value.toLocaleTimeString(language),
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
