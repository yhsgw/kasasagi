// 画面の言語と、文を出すための部品。
import {
  createContext,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { FALLBACK, languageFor } from "../i18n/choose.ts";
import { LANGUAGES, type Language } from "../i18n/languages.ts";
import {
  type Key,
  type Message,
  type NamesOf,
  pieces,
  type Text,
  TextError,
  translator,
} from "../i18n/message.ts";

export const LanguageContext = createContext<Language>(FALLBACK);
const ChooseContext = createContext<(language: Language) => void>(() => {});

/** 選んだ言語は、表示の設定と同じく、ブラウザだけが覚える */
const KEY = "kasasagi.lang";

function load(): Language {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // 保存を禁じているブラウザでは、ブラウザの言語に合わせる
  }
  return languageFor(saved, navigator.languages);
}

/** 画面の言語。切り替えても、部品は作り直さないので、編集中の内容は消えない。ほかのタブは、次に読み込んだときに変わる */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(load);
  useLayoutEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const choose = useCallback((next: Language) => {
    setLanguage(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // 保存できなくても、開いている間は使える
    }
  }, []);
  return (
    <LanguageContext value={language}>
      <ChooseContext value={choose}>{children}</ChooseContext>
    </LanguageContext>
  );
}

/** 言語を選ぶ欄。今の言語が読めなくても分かるように、見出しは 2 つの言語で、名前はそれぞれの言語で書く */
export function LanguageSelect() {
  const language = useContext(LanguageContext);
  const choose = useContext(ChooseContext);
  const label = (["en", "ja"] as const).map((l) => translator(l)("app.language")).join(" / ");
  return (
    <label className="language">
      {label}
      <select aria-label={label} value={language} onChange={(e) => choose(e.target.value as Language)}>
        {LANGUAGES.map((l) => (
          <option key={l} value={l} lang={l}>
            {translator(l)("app.languageName")}
          </option>
        ))}
      </select>
    </label>
  );
}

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

/** 失敗の理由 */
export const reasonOf = (e: unknown): Text => (e instanceof TextError ? e.text : (e as Error).message);
export type { Message, Text };
