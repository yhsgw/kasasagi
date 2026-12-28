// 配布用のイメージに、動かすのに要るソースが全部入ることを確かめる。
// 新しいフォルダを足して COPY を忘れると、コンテナが起動しなくなる。パッケージは、入り口からまとめて作るので漏れない。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseSync } from "vite";
import { expect, test } from "vitest";

/** 入り口から、相対パスの import でたどれるファイル */
function reachable(entry: string): string[] {
  const seen = new Set([entry]);
  for (const file of seen) {
    const source = readFileSync(file, "utf8");
    const { module } = parseSync(file, source);
    const names = [
      ...module.staticImports.map((i) => i.moduleRequest.value),
      ...module.dynamicImports.map((i) =>
        source.slice(i.moduleRequest.start, i.moduleRequest.end).replace(/^["']|["']$/g, ""),
      ),
      ...module.staticExports.flatMap((e) => e.entries.map((x) => x.moduleRequest?.value ?? "")),
    ];
    for (const name of names) if (name.startsWith(".")) seen.add(join(dirname(file), name));
  }
  return [...seen];
}

/** その段階と、もとにした段階で、イメージに入れるソース */
function copied(stage: string): string[] {
  const stages = readFileSync("docker/Dockerfile", "utf8").split(/^FROM /m);
  const found = stages.find((s) => new RegExp(`^\\S+ AS ${stage}\\s`).test(s));
  if (found === undefined) return [];
  const own = [...found.matchAll(/^COPY (src\/\S+) \.\/(\S+)$/gm)].filter((m) => m[1] === m[2]);
  return [...own.map((m) => `${m[1]}/`), ...copied(found.split(" ")[0] ?? "")];
}

test.each([
  ["app", "src/server/cli.ts"],
  ["cli", "src/cli/main.ts"],
])("%s のイメージに、%s から使うファイルが全部入る", (stage, entry) => {
  const files = reachable(entry);
  expect(files.length).toBeGreaterThan(50);
  expect(files).toContain("src/i18n/ja.ts");
  const folders = copied(stage);
  expect(files.filter((f) => !folders.some((d) => f.startsWith(d)))).toEqual([]);
});
