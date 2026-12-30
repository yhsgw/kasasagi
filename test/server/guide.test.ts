// エージェント向けの手引き。文書と同じものを出すこと、中のコマンドと例が、今の版で本当に動くこと。
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { run } from "../../src/cli/command.ts";
import { CARDINALITIES, DATABASES, FORMAT_VERSION, formatVersionOf } from "../../src/core/model.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { JAPANESE } from "../japanese.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const { version } = JSON.parse(read("package.json"));
const pathOf = (name: string, language: Language) =>
  language === "ja" ? `docs/${name}.md` : `docs/${language}/${name}.md`;
const GUIDE = Object.fromEntries(LANGUAGES.map((l) => [l, read(pathOf("agent-guide", l))])) as Record<
  Language,
  string
>;
const MAIN = join(ROOT, "src/cli/main.ts");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "guide-"));
});
afterEach(() => rm(dir, { recursive: true }));

async function command(...args: string[]) {
  let [out, err] = ["", ""];
  const code = await run(args, {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

describe.each(LANGUAGES)("%s の手引き", (language) => {
  const guide = GUIDE[language];

  test("文書から、ほかの言語への案内の 1 行だけを除いたものを出す。8 KB まで", async () => {
    const { code, out, err } = await command("guide", "--lang", language);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    const [title, , link, , ...body] = guide.split("\n");
    expect(link).toMatch(/^\S*English\S* \| \S*日本語\S*$/);
    expect(out).toBe([title, "", ...body].join("\n"));
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(8 * 1024);
    expect(JAPANESE.test(out)).toBe(language === "ja");
    // 相対のリンクは、端末ではたどれない
    expect(out).not.toMatch(/\]\(/);
  });

  test("モデルのない空のフォルダで、書き込みも通信も許さなくても動き、何も残さない", () => {
    // 読むことだけを許すと、書き込み、通信、別のプログラムの起動は、Node.js が断る
    const limits = ["--permission", "--allow-fs-read=*"];
    const found = spawnSync(process.execPath, [...limits, MAIN, "guide", "--lang", language], {
      ...{ cwd: dir, encoding: "utf8" },
      env: { TMPDIR: dir, HOME: dir },
    });
    expect({ status: found.status, stderr: found.stderr }).toEqual({ status: 0, stderr: "" });
    expect(found.stdout).toContain("kasasagi check");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("初めに、今の版と、書ける formatVersion を書いてある", () => {
    const [intro = ""] = guide.split("\n## ");
    expect(intro).toContain(`kasasagi@${version}`);
    expect(intro).toMatch(new RegExp(`\`formatVersion\`.* ${FORMAT_VERSION}\\b`));
  });

  const examples = [...guide.matchAll(/^ *```json\n([\s\S]*?)^ *```$/gm)].map((m) => m[1] as string);
  const save = (text: string) => {
    mkdirSync(join(dir, "db"), { recursive: true });
    writeFileSync(join(dir, "db/myapp.kasasagi.json"), text);
    return join(dir, "db/myapp.kasasagi.json");
  };
  const check = async (path: string) => {
    const { code, out } = await command("check", path, "--format", "json");
    return { code, ...JSON.parse(out) };
  };

  test("JSON の例は、そのまま check が 0 になり、整っている。ビューの columns もある", async () => {
    expect(examples).toHaveLength(1);
    for (const text of examples) {
      const path = save(text);
      expect(await check(path)).toMatchObject({ code: 0, result: "ok", issues: [] });
      expect((await command("format", path, "--check")).code).toBe(0);
      const { code, out } = await command("ddl", path);
      expect(code).toBe(0);
      expect(out).toMatch(/CREATE VIEW .*new_orders/);
      const { views } = JSON.parse(text);
      expect(views[0].columns.map((c: { name: string }) => c.name)).toEqual(["id", "customer_email"]);
      expect(views[0].sql.length).toBeGreaterThan(1);
    }
  });

  test("手引きに書いた、check、format の動きと値が、今の版と合っている", async () => {
    const model = JSON.parse(examples[0] as string);
    // columns を省いても、check は知らせない
    const { columns: _, ...view } = model.views[0];
    expect(await check(save(JSON.stringify({ ...model, views: [view] })))).toMatchObject({ result: "ok" });
    // 推測した項目名には、使える項目名が出る
    const guessed = { name: "v", definition: "select 1" };
    const wrong = save(JSON.stringify({ ...model, views: [guessed] }));
    const found = await check(wrong);
    expect(found).toMatchObject({
      code: 2,
      issues: [{ code: "unknownProperty", pointer: "/views/0/definition" }],
    });
    expect(found.issues[0].allowed).toEqual(expect.arrayContaining(["sql", "columns"]));
    expect((await command("format", wrong)).code).toBe(2);
    // ビューがなくなると変わる formatVersion は、format が直す
    const none = save(JSON.stringify({ ...model, views: [] }));
    expect((await check(none)).code).toBe(2);
    expect((await command("format", none)).code).toBe(0);
    expect(await check(none)).toMatchObject({ code: 0, result: "ok" });

    const line = (start: string) => guide.split("\n").find((l) => l.startsWith(start)) ?? "";
    expect(line("- `childCardinality`").match(/`[\d.n]+`/g)).toEqual(CARDINALITIES.map((c) => `\`${c}\``));
    const versions = [FORMAT_VERSION, ...DATABASES.slice(0, 2).map((d) => formatVersionOf(d, false))];
    expect(DATABASES[0]).toBe("postgresql");
    expect(new Set(DATABASES.slice(1).map((d) => formatVersionOf(d, false))).size).toBe(1);
    expect(line("- `formatVersion`").match(/ \d\b/g)?.map(Number)).toEqual(versions);
  });

  test("手引きと案内の文書にあるコマンドは、すべて動く", async () => {
    const texts = [guide, read(pathOf("agents", language))];
    /** コードに書かれたコマンド。… は、続きを省いた印 */
    const written = new Set(
      texts.flatMap((text) => {
        const blocks = [...text.matchAll(/^ *```sh\n([\s\S]*?)^ *```$/gm)].map((m) => m[1] as string);
        const inline = [...text.matchAll(/`((?:npx|kasasagi)[ @][^`\n]*)`/g)].map((m) => m[1] as string);
        return [...blocks.flatMap((b) => b.split("\n")), ...inline].map((c) => c.trim()).filter(Boolean);
      }),
    );
    const path = "db/myapp.kasasagi.json";
    const ran: string[] = [];
    for (const line of written) {
      if (line === `kasasagi@${version}`) continue;
      const words = line.replace(/^npx --yes kasasagi@(\S+)/, (_, v) => {
        expect(v, line).toBe(version);
        return "kasasagi";
      });
      const [name, ...args] = words.replace(/ …$/, ` ${path}`).split(" ");
      expect(name, line).toBe("kasasagi");
      save(examples[0] as string);
      ran.push(args[0] as string);
      if (args[0] === path) {
        await opensScreen(args);
        continue;
      }
      const { status, stderr } = spawnSync(process.execPath, [MAIN, ...args], { cwd: dir, encoding: "utf8" });
      expect({ line, status, stderr }).toEqual({ line, status: 0, stderr: "" });
    }
    expect([...new Set(ran)].sort()).toEqual(["check", "db/myapp.kasasagi.json", "format", "guide", "show"]);
  });

  /** 画面の起動。端末に、鍵の入った URL が出る */
  async function opensScreen(args: string[]): Promise<void> {
    const server = join(ROOT, "src/server/cli.ts");
    const child = spawn(process.execPath, [server, "--api-only", "--port", "6397", ...args], {
      ...{ cwd: dir, stdio: ["ignore", "pipe", "inherit"] },
      env: { ...process.env, HOME: dir, XDG_STATE_HOME: dir },
    });
    const ended = new Promise((done) => child.on("close", done));
    let out = "";
    for await (const text of child.stdout) {
      out += text;
      if (out.includes("Ctrl+C")) break;
    }
    child.kill();
    await ended;
    expect(out).toContain("/#token=");
  }

  test("手引きに書いた指定は、コマンドの使い方にある", async () => {
    const usage = (await command("guide", "--help", "--lang", language)).out;
    const options = new Set(guide.match(/--(?!yes\b)[a-z][a-z-]*/g));
    expect(options.size).toBeGreaterThan(5);
    for (const option of options) expect(usage).toContain(option);
  });
});

test.each([
  ["db/himitsu.kasasagi.json", "guide に、ファイルの名前は要りません"],
  ["--output=himitsu", "指定が正しくありません: --output"],
])("引数 %s を付けると、値を出さずに 2 で終わる", async (given, reason) => {
  const { code, out, err } = await command("guide", given, "--lang", "ja");
  expect({ code, out }).toEqual({ code: 2, out: "" });
  expect(err.split("\n")[0]).toBe(reason);
  expect(err).not.toContain("himitsu");
});

test("--help と README から、手引きにたどれる", async () => {
  for (const language of LANGUAGES) {
    for (const main of [MAIN, join(ROOT, "src/server/cli.ts")]) {
      const args = [main, "--help", "--lang", language];
      const { stdout } = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
      expect(stdout).toMatch(/^ {2}kasasagi guide\b/m);
    }
    expect(read(language === "ja" ? "README.ja.md" : "README.md")).toContain(
      `](${pathOf("agents", language)})`,
    );
  }
});
