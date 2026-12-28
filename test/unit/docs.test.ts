// 文書のリンク切れと、npm のページに出す README。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { packagedReadme } from "../../scripts/readme.ts";
import { pathOf, textOf } from "../../scripts/translations.ts";

const root = resolve(import.meta.dirname, "../..");
const documents = [
  ...["README.md", "README.ja.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md"],
  ...readdirSync(join(root, "docs"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => join("docs", f)),
];
/** コードの中の [ ] は、リンクではない */
const prose = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/^ *```[\s\S]*?^ *```$/gm, "")
    .replace(/`[^`\n]*`/g, (code) => code.replace(/[[\]()]/g, ""));

/** GitHub が見出しに付ける名前 */
function anchors(path: string): Set<string> {
  const used = new Map<string, number>();
  const text = readFileSync(join(root, path), "utf8").replace(/^ *```[\s\S]*?^ *```$/gm, "");
  return new Set(
    [...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => {
      const name = (heading as string)
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
        .replaceAll(" ", "-");
      const count = used.get(name) ?? 0;
      used.set(name, count + 1);
      return count === 0 ? name : `${name}-${count}`;
    }),
  );
}

describe("リンクの先がある", () => {
  test.each(documents)("%s", (path) => {
    const broken = [...prose(path).matchAll(/\]\((?!https?:)([^)\s]*)\)/g)]
      .map(([, to]) => to as string)
      .filter((to) => {
        const [file = "", anchor] = to.split("#");
        const target = file === "" ? path : join(dirname(path), file);
        if (!existsSync(join(root, target))) return true;
        return anchor !== undefined && !anchors(target).has(decodeURIComponent(anchor));
      });
    expect(broken).toEqual([]);
  });
});

test("リポジトリの URL で書いたリンクの先も、リポジトリの中にある", () => {
  const paths = documents.flatMap((d) =>
    readFileSync(join(root, d), "utf8")
      .split("https://github.com/yhsgw/kasasagi/")
      .slice(1)
      .flatMap((rest) => rest.match(/^(?:blob|raw)\/main\/([^)\s#]+)/)?.[1] ?? []),
  );
  expect(paths).toContain("examples/library-views.kasasagi.json");
  expect(paths).toContain("examples/en/library-views.kasasagi.json");
  expect(paths.filter((p) => !existsSync(join(root, p)))).toEqual([]);
});

test("使い方の文書に書いた版の番号は、今の版と同じ", () => {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  // development.md の番号は、公開の手順の例
  const found = documents
    .filter((d) => d !== join("docs", "development.md"))
    .flatMap((d) => [...readFileSync(join(root, d), "utf8").matchAll(/kasasagi@(\d[\d.]*\d)/g)])
    .map(([, v]) => v);
  expect(new Set(found)).toEqual(new Set([version]));
});

test("npm のページに出す README では、相対のリンクと画像だけを、その版の URL に変える", () => {
  const text =
    "![図](docs/a.png) [使い方](docs/usage.md#比べる)、[外](https://example.com/)、[中](#始め方) [LICENSE](LICENSE)";
  expect(packagedReadme(text, "https://example.com/r", "1.2.3")).toBe(
    "![図](https://example.com/r/raw/v1.2.3/docs/a.png) [使い方](https://example.com/r/blob/v1.2.3/docs/usage.md#比べる)、[外](https://example.com/)、[中](#始め方) [LICENSE](https://example.com/r/blob/v1.2.3/LICENSE)",
  );
});

test("英語の文書から、まだ英語のない文書へのリンクには、日本語だと分かる印がある", () => {
  const english = [
    ...["README", "SECURITY", "CONTRIBUTING"].map((n) => ({ path: pathOf(n, "en"), text: textOf(n, "en") })),
    ...documents
      .filter((d) => d.startsWith(join("docs", "en")))
      .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") })),
  ];
  const unmarked = english.flatMap(({ path, text }) =>
    [...text.matchAll(/\]\((?!https?:|#)([^)\s#]+)[^)\s]*\)(.{0,10})/g)]
      .filter(([, to, after]) => {
        const target = relative(root, resolve(root, dirname(path), to as string));
        const japanese =
          target.startsWith("docs/") && target.endsWith(".md") && !target.startsWith("docs/en/");
        return japanese !== (after as string).startsWith(" (Japanese");
      })
      // ほかの言語の README への案内は、その言語の名前で書く
      .filter(([, to]) => to !== "README.ja.md")
      .map(([link]) => `${path}: ${link}`),
  );
  expect(unmarked).toEqual([]);
});
