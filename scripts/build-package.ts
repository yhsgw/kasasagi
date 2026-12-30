// 配布用のパッケージ(.tgz)を作る。./dev package から呼ぶ。公開はしない。
// 引数は、できたものを置くフォルダ。同じソースからは、いつ、どこで作っても、同じ中身になる。
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, type Plugin } from "vite";
import { REPOSITORY } from "../src/server/program.ts";
import { completed, type Library, licensesOf, type Used } from "./licenses.ts";
import { packagedReadme } from "./readme.ts";

const [out = "out"] = process.argv.slice(2);
const root = resolve(import.meta.dirname, "..");
const LICENSES = "licenses.json";
/** lib/ に置くもの。1 行を 1 回でまとめる。DB につなぐ部品は、使うときに読み込む別のファイルになる */
const ENTRIES: Record<string, string>[] = [
  { server: "src/server/cli.ts", command: "src/cli/main.ts" },
  // 権限を絞ったプロセスで動く。ほかのファイルに頼らない形にして、読むのを許すのを、それだけにする
  { "sqlite-reader": "src/server/import/sqlite-reader.ts" },
];

/** それだけで 1 つのファイルになるもの。ほかは、すべて shared.mjs に入れる */
const APART =
  /\/node_modules\/(?!zod\/)|\/src\/(cli\/|server\/(cli|app|import\/mysql|import\/postgresql)\.ts)|^\0/;

const work = mkdtempSync(join(tmpdir(), "kasasagi-package-"));
try {
  const folder = join(work, "package");
  const libraries = [...(await bundleWeb(join(folder, "web"))), ...(await bundleLib(join(folder, "lib")))];
  cpSync(join(root, "packaging"), folder, { recursive: true });
  chmodSync(join(folder, "bin/kasasagi.js"), 0o755);
  cpSync(join(root, "LICENSE"), join(folder, "LICENSE"));
  // guide が出す手引き
  for (const guide of ["docs/agent-guide.md", "docs/en/agent-guide.md"])
    cpSync(join(root, guide), join(folder, guide));
  const readme = readFileSync(join(root, "README.md"), "utf8");
  writeFileSync(join(folder, "README.md"), packagedReadme(readme, REPOSITORY, manifest().version));
  writeFileSync(join(folder, "THIRD-PARTY-LICENSES.md"), licensesOf(libraries));
  writeFileSync(join(folder, "package.json"), `${JSON.stringify(manifest(), null, 2)}\n`);
  mkdirSync(out, { recursive: true });
  // npm pack は、日時と持ち主をそろえて詰める
  const [name] = execFileSync(
    "npm",
    ["pack", "--silent", "--ignore-scripts", "--pack-destination", resolve(out)],
    {
      cwd: folder,
      encoding: "utf8",
    },
  ).split("\n");
  console.log(join(out, name as string));
} finally {
  rmSync(work, { recursive: true, force: true });
}

function manifest() {
  const { name, version, description, license } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  return {
    name,
    version,
    description,
    license,
    keywords: ["er-diagram", "database", "schema", "ddl", "postgresql", "mysql", "mariadb", "sqlite"],
    homepage: `${REPOSITORY}#readme`,
    bugs: `${REPOSITORY}/issues`,
    repository: { type: "git", url: `git+${REPOSITORY}.git` },
    // bin/kasasagi.js も、同じ版を確かめる
    engines: { node: "^24.15.0 || ^26.0.0" },
    bin: { kasasagi: "bin/kasasagi.js" },
  };
}

async function bundleWeb(outDir: string): Promise<Library[]> {
  const used: Used = new Map();
  await build({
    configFile: join(root, "vite.config.ts"),
    configLoader: "native",
    logLevel: "error",
    plugins: [collect(used)],
    build: { outDir, license: { fileName: LICENSES } },
  });
  return takeLicenses(outDir, used);
}

async function bundleLib(outDir: string): Promise<Library[]> {
  const found: Library[] = [];
  for (const input of ENTRIES) {
    const used: Used = new Map();
    await build({
      root,
      configFile: false,
      cacheDir: "/tmp/vite",
      publicDir: false,
      logLevel: "error",
      plugins: [collect(used)],
      ssr: { noExternal: true, target: "node" },
      build: {
        ssr: true,
        target: "node24",
        outDir,
        emptyOutDir: false,
        license: { fileName: LICENSES },
        // 読んで確かめられるように、縮めない。まとめる前の場所を書いたコメントは入れない
        minify: false,
        rolldownOptions: {
          experimental: { attachDebugInfo: "none" },
          input,
          output: {
            entryFileNames: "[name].mjs",
            // 名前は、中身の src のファイルから決まる。main.ts から読み込む command.ts は、入り口と区別する
            chunkFileNames: ({ name }) => (name === "command" ? "run-command.mjs" : "[name].mjs"),
            ...("server" in input
              ? { codeSplitting: { groups: [{ name: "shared", test: (id: string) => !APART.test(id) }] } }
              : {}),
          },
        },
      },
    });
    found.push(...takeLicenses(outDir, used));
  }
  return found;
}

/** 実際に入ったライブラリを集める。ライセンスの一覧の漏れを見つけるため */
function collect(used: Used): Plugin {
  return {
    name: "collect-libraries",
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const [id, { renderedLength }] of Object.entries(chunk.modules)) {
          const [folder, name] = id.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//) ?? [];
          if (folder !== undefined && name !== undefined && renderedLength > 0) used.set(name, folder);
        }
      }
    },
  };
}

function takeLicenses(outDir: string, used: Used): Library[] {
  const path = join(outDir, LICENSES);
  const listed = JSON.parse(readFileSync(path, "utf8")) as Library[];
  rmSync(path);
  return completed(listed, used);
}
