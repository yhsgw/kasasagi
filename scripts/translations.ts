// 文書の訳の記録(docs/translations.json)。日本語と英語は、片方だけを直すと単体テストが失敗する。
// ほかの言語は、訳したあとに英語が変わったものを知らせるだけにする。
//   node scripts/translations.ts            古くなった文書を一覧にする
//   node scripts/translations.ts --accept   今の日本語と英語が合っていることを記録する
//   node scripts/translations.ts --accept fr  今の英語をもとに訳したことを記録する(fr の文書だけ)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** 文書の名前と言語ごとの値。日本語と英語はその文書の値、ほかの言語は、訳すもとにした英語の文書の値 */
export type Fingerprints = Record<string, Record<string, string>>;

const RECORD = "docs/translations.json";
/** 1 つのファイルに、英語、日本語の順で続けて書くもの */
const TOGETHER = ["SECURITY", "CONTRIBUTING"];

export function pathOf(name: string, language: string): string {
  if (TOGETHER.includes(name)) return `${name}.md`;
  if (name === "README") return language === "en" ? "README.md" : `README.${language}.md`;
  return language === "ja" ? `docs/${name}.md` : `docs/${language}/${name}.md`;
}

const readText = (path: string) => readFileSync(path, "utf8");

export function textOf(name: string, language: string, read = readText): string {
  const text = read(pathOf(name, language));
  if (!TOGETHER.includes(name)) return text;
  // いちばん大きい見出しで分ける
  const [en = "", ja = ""] = text.split(/^(?=# )/m);
  return language === "ja" ? ja : en;
}

export const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const COMMENT: Record<string, RegExp> = {
  sh: /(^|\s)#\s.*$/,
  yaml: /(^|\s)#\s.*$/,
  sql: /(^|\s)--\s.*$/,
};

/** コードの 1 行から、言語で変わってよい所を除く。置き換えて使う値は、日本語か、HOST のような大文字で書く */
const codeOf = (line: string, info: string, language: string) =>
  line
    .replace(COMMENT[info] ?? /$^/, "$1")
    .replace(info === "yaml" ? /^( *- name: ).+$/ : /$^/, "$1_") // CI のステップの名前
    .replace(/<\S(?:[^<>]*\S)?>|\[[\p{L} ]+\]/gu, "_")
    .replace(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]+/gu, "_")
    .replace(/\b(?:DATABASE|DATASET|HOST|INSTANCE|PASSWORD|PROJECT|REGION|TABLE|USER|VIEW)\b/g, "_")
    // モデルの例の論理名と型ドメイン。英語では大文字で始め、小文字で始まる物理名と区別する
    .replace(
      info === "json" || info === "diff" ? /("(?:name|logicalName|domain)": )"[A-Z_][^"]*"/g : /$^/g,
      '$1"_"',
    )
    .replaceAll("examples/en/", "examples/")
    .replace(new RegExp(`\\b${language}\\b`, "g"), "_")
    .trim();

/** 見出しの段、コード、表の行の数。種類の書かれていないコードは、画面に出る文なので、行の数だけを見る */
export function shapeOf(text: string, language: string): string[] {
  const shape: string[] = [];
  let code: { info: string; lines: string[] } | undefined;
  let rows = 0;
  for (const line of [...text.split("\n"), ""]) {
    const fence = line.match(/^ *```(\w*)$/);
    if (code) {
      if (!fence) code.lines.push(line);
      else {
        const { info, lines } = code;
        shape.push(
          info === ""
            ? `コード ${lines.length} 行`
            : `${info}\n${lines.map((l) => codeOf(l, info, language)).join("\n")}`,
        );
        code = undefined;
      }
      continue;
    }
    if (/^ *\|/.test(line)) {
      rows++;
      continue;
    }
    if (rows > 0) shape.push(`表 ${rows} 行`);
    rows = 0;
    if (fence) code = { info: fence[1] ?? "", lines: [] };
    else if (/^#+ /.test(line)) shape.push(line.split(" ")[0] ?? "");
  }
  return shape;
}

/** 日本語と英語のほかで、訳したあとに英語が変わった文書 */
export function outdated(record: Fingerprints, read = readText): string[] {
  return Object.entries(record).flatMap(([name, { en: _en, ja: _ja, ...others }]) => {
    const now = fingerprint(textOf(name, "en", read));
    return Object.entries(others)
      .filter(([, from]) => from !== now)
      .map(([language]) => pathOf(name, language));
  });
}

if (import.meta.main) {
  const [option, language] = process.argv.slice(2);
  const record: Fingerprints = JSON.parse(readText(RECORD));
  if (option === "--accept") {
    for (const [name, values] of Object.entries(record)) {
      const en = fingerprint(textOf(name, "en"));
      if (language === undefined) Object.assign(values, { en, ja: fingerprint(textOf(name, "ja")) });
      else if (existsSync(pathOf(name, language))) values[language] = en;
    }
    writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
  }
  for (const path of outdated(record)) console.log(`英語が変わったので、訳を確かめてください: ${path}`);
}
