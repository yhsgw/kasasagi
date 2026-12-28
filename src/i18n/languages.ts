// 言語の一覧。言語を増やすときは、訳のファイルを 1 つ作り、ここに 1 行を足す。
import { en } from "./en.ts";
import { ja } from "./ja.ts";
import type { Texts } from "./message.ts";

/** 日本語と英語は、文が全部そろっている。ほかの言語は途中でもよく、足りない文は英語で出す */
export const TEXTS = { ja, en } satisfies Record<string, Partial<Texts>>;
export type Language = keyof typeof TEXTS;
export const LANGUAGES = Object.keys(TEXTS) as Language[];

/** 今、利用者に出している言語。ほかの言語は、テストの中だけで使う */
export const LANGUAGE: Language = "ja";
