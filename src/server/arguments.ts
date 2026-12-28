// 画面の起動とコマンドの、引数の扱いのうち同じもの。
import { languageFrom, languageOf } from "../i18n/choose.ts";
import { LANGUAGES, type Language } from "../i18n/languages.ts";
import { type Message, message } from "../i18n/message.ts";

export const SECRET_REFUSED: Message = message("cli.secretRefused");

export const LOCAL_DB_IGNORED: Message = message("cli.localDbIgnored");

/** 端末の履歴とプロセスの一覧に残るので、パスワードは引数で受け取らない */
export const hasSecret = (args: readonly string[]): boolean =>
  args.some((a) => /^--?p(ass(word|wd)?|wd)?(=|$)/i.test(a) || /^-p./i.test(a) || a.includes("://"));

/** parseArgs が断った理由。指定の名前だけを示し、= の後ろの値は出さない */
export function wrongOption(e: unknown): Message {
  const name = (e as Error).message.match(/'(--?[\w-]+)/)?.[1];
  return name ? message("cli.wrongOptionName", { option: name }) : message("cli.wrongOption");
}

export const WRONG_LANGUAGE: Message = message("cli.choices", { option: "--lang", values: LANGUAGES });

/** 端末に出す言語 */
export interface Chosen {
  language: Language;
  /** --lang の値が正しくない。そのときの language は、環境変数で決めたもの */
  wrong: boolean;
  /** --lang を除いた引数 */
  rest: string[];
}

/** --lang を取り出す。ほかの引数の誤りも、その言語で知らせるために、先に読む。given は、指定がないときの言語 */
export function takeLanguage(args: readonly string[], given = languageFrom(process.env)): Chosen {
  const rest: string[] = [];
  let [language, wrong] = [given, false];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    // -- の後ろは、ファイルの名前
    if (arg === "--") return { language, wrong, rest: [...rest, ...args.slice(i)] };
    if (arg !== "--lang" && !arg.startsWith("--lang=")) {
      rest.push(arg);
      continue;
    }
    const found = languageOf(arg === "--lang" ? args[++i] : arg.slice("--lang=".length));
    if (found) language = found;
    else wrong = true;
  }
  return { language: wrong ? given : language, wrong, rest };
}
