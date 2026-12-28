// ソースを構文解析して、コードの中の文字を取り出す。コメントは含まない。
import { readdirSync, readFileSync } from "node:fs";
import { parseSync } from "vite";

export interface Literal {
  file: string;
  /** 文字列、JSX の地の文、正規表現、テンプレートの地の文。テンプレートの値の場所は \0 にする */
  text: string;
}

/** ひらがな、カタカナ、漢字と、日本語の記号 */
export const JAPANESE = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;

function textOf(node: Record<string, unknown>): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "Literal" && node.regex) return (node.regex as { pattern: string }).pattern;
  if (node.type === "JSXText") return node.value as string;
  if (node.type !== "TemplateLiteral") return undefined;
  return (node.quasis as { value: { raw: string } }[]).map((q) => q.value.raw).join("\0");
}

function walk(node: unknown, found: (text: string) => void): void {
  if (Array.isArray(node)) for (const child of node) walk(child, found);
  else if (node !== null && typeof node === "object") {
    const text = textOf(node as Record<string, unknown>);
    if (text !== undefined) found(text);
    for (const child of Object.values(node)) walk(child, found);
  }
}

/** src にあるコードの文字。訳のファイルは除く */
export function sourceLiterals(): Literal[] {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/^i18n\/[a-z]{2,3}(-\w+)*\.ts$/.test(f))
    .sort();
  return files.flatMap((file) => {
    const { program, errors } = parseSync(file, readFileSync(`src/${file}`, "utf8"));
    if (errors.length > 0) throw new Error(`${file} を読めない`);
    const literals: Literal[] = [];
    walk(program, (text) => literals.push({ file, text }));
    return literals;
  });
}
