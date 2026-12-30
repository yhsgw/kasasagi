// 出力の中で案内する文書が、動いているものと同じ版の、実際にある文書を指すことを確かめる。
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { documentUrl, REPOSITORY } from "../../src/server/program.ts";
import { sourceLiterals } from "../japanese.ts";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

test("package.json の版のタグを指す", () => {
  expect(documentUrl("docs/safe-changes.md")).toBe(
    `https://github.com/yhsgw/kasasagi/blob/v${version}/docs/safe-changes.md`,
  );
});

// すべてのソースを構文まで読むので、混んだ PC では 5 秒を超えることがある
test("案内する文書があり、URL の形は 1 か所だけで作る", { timeout: 30_000 }, () => {
  const named = sourceLiterals().filter(({ text }) => /\bdocs\/\S+\.md/.test(text));
  expect(named.length).toBeGreaterThan(0);
  for (const { text } of named) expect(existsSync(text), text).toBe(true);
  const places = sourceLiterals().filter(({ text }) => text.includes(new URL(REPOSITORY).host));
  expect(places.map(({ file }) => file)).toEqual(["server/program.ts"]);
});
