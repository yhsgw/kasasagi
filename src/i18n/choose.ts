// 言語の決め方。値は、知っている言語の一覧と比べるだけで、ファイルの場所や命令には使わない。
import { LANGUAGES, type Language } from "./languages.ts";

/** ほかに決めるものがないときと、対応していない言語のときに使う */
export const FALLBACK: Language = "en";

/** ja、ja-JP、ja_JP.UTF-8 のような言語の名前から、対応している言語を探す。C と POSIX は、どれにも合わない */
export function languageOf(name: string | undefined): Language | undefined {
  const [tag = ""] = (name ?? "").toLowerCase().split(/[.@]/);
  const parts = tag.split(/[-_]/);
  // 地域や文字まで分けた訳があれば、それを先に選ぶ
  for (let count = parts.length; count > 0; count--) {
    const found = LANGUAGES.find((l) => l.toLowerCase() === parts.slice(0, count).join("-"));
    if (found) return found;
  }
  return undefined;
}

/** 端末の言語。順番は POSIX と同じで、空でない最初のものだけを見る */
export function languageFrom(env: Readonly<Record<string, string | undefined>>): Language {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG;
  return languageOf(env.KASASAGI_LANG) ?? languageOf(locale) ?? FALLBACK;
}

/** 画面の言語。wanted はブラウザの言語の一覧で、優先する順に並んでいる */
export function languageFor(saved: string | null, wanted: readonly string[]): Language {
  return [saved ?? "", ...wanted].map(languageOf).find((l) => l !== undefined) ?? FALLBACK;
}
