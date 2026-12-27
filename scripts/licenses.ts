// 配布用のパッケージに入ったライブラリの、ライセンスの一覧。漏れや、配ってよいか分からないものがあれば、失敗にする。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Library {
  name: string;
  version: string;
  /** package.json の license */
  identifier?: string | null;
  text?: string | null;
}

/** 実際に入ったライブラリの、名前とフォルダ */
export type Used = Map<string, string>;

/** 配ってよいライセンス */
const ALLOWED = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0"]);
/** 本文のファイルがなく、同じ著作権者のライブラリの本文を使うもの */
const SAME_LICENSE: Record<string, string> = { "react-compiler-runtime": "react" };

/** まとめる道具が作った一覧に、足りない本文を足す。実際に入ったものが一覧になければ、失敗にする */
export function completed(listed: readonly Library[], used: Used): Library[] {
  const missing = [...used.keys()].filter((name) => !listed.some((l) => l.name === name));
  if (missing.length > 0) throw new Error(`ライセンスの一覧にないライブラリ: ${missing.join("、")}`);
  // Apache-2.0 は、NOTICE があれば、それも一緒に配ることを求めている。今は 1 つもない
  const notice = [...used].filter(([, folder]) => readdirSync(folder).some((f) => /^notice/i.test(f)));
  if (notice.length > 0) {
    throw new Error(`NOTICE も配る必要があるライブラリ: ${notice.map(([name]) => name).join("、")}`);
  }
  return listed.map((l) => ({ ...l, text: l.text?.trim() || writtenElsewhere(l.name, used.get(l.name)) }));
}

/** ライセンスのファイルがないとき、README の節か、同じ著作権者のライブラリから本文を取る */
function writtenElsewhere(name: string, folder: string | undefined): string | undefined {
  if (folder === undefined) return undefined;
  const same = SAME_LICENSE[name];
  if (same !== undefined) {
    // コードの先頭にある著作権の行が、同じであること
    const { main } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { main: string };
    const owner = readFileSync(join(folder, main), "utf8").match(/Copyright \(c\) .*/)?.[0];
    const license = readFileSync(join(folder, "..", same, "LICENSE"), "utf8");
    return owner !== undefined && license.includes(owner) ? license : undefined;
  }
  const readme = join(folder, "README.md");
  if (!existsSync(readme)) return undefined;
  const text = readFileSync(readme, "utf8")
    .split(/^#+ *licen[sc]e *$/im)[1]
    ?.split(/^#+ /m)[0]
    ?.trim();
  return text && /copyright/i.test(text) && /permission/i.test(text) ? text : undefined;
}

/** THIRD-PARTY-LICENSES.md の中身 */
export function licensesOf(libraries: readonly Library[]): string {
  const unique = new Map(libraries.map((l) => [`${l.name}@${l.version}`, l]));
  const sorted = [...unique].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, l]) => l);
  const wrong = sorted.filter((l) => !ALLOWED.has(l.identifier ?? "") || !l.text?.trim());
  if (wrong.length > 0) {
    const names = wrong.map(
      (l) => `${l.name}(${l.identifier || "不明"}${l.text?.trim() ? "" : "、本文なし"})`,
    );
    throw new Error(`配ってよいか分からないライブラリ: ${names.join("、")}`);
  }
  return [
    "# 使っているライブラリのライセンス",
    "",
    "kasasagi のパッケージには、次のライブラリが含まれています。",
    ...sorted.flatMap((l) => [
      "",
      `## ${l.name} ${l.version}(${l.identifier})`,
      "",
      ...(l.text as string)
        .trim()
        .split(/\r?\n/)
        .map((line) => `> ${line}`.trimEnd()),
    ]),
    "",
  ].join("\n");
}
