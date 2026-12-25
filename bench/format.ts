// 保存形式の性能を測る。./dev bench で実行し、Markdown の表を出す。
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parseModel, serializeModel, validateModel } from "../src/core/file.ts";
import type { Model } from "../src/core/model.ts";
import { generateModel } from "../test/generate.ts";

const dir = mkdtempSync(join(tmpdir(), "kasasagi-bench-"));

interface Format {
  label: string;
  /** 書き出してファイルに置き、合計バイト数を返す */
  write(m: Model): number;
  /** ファイルから読み、検証まで済ませる */
  read(): Model;
  /** 配置だけを変えたときの保存。省略すると write と同じ */
  writeLayout?(m: Model): number;
  /** 時間がかかりすぎるので、これより大きいモデルでは測らない */
  maxTables?: number;
}

const path = (name: string) => join(dir, name);
const put = (name: string, text: string) => {
  writeFileSync(path(name), text);
  return Buffer.byteLength(text);
};
const get = (name: string) => readFileSync(path(name), "utf8");
const layoutText = (m: Model) => `${JSON.stringify(m.layout, null, 1)}\n`;

const formats: Format[] = [
  {
    label: "**JSON・1 ファイル(採用)**",
    write: (m) => put("one.json", serializeModel(m)),
    read: () => parseModel(get("one.json")),
  },
  {
    label: "JSON・配置だけ別ファイル",
    write: (m) => put("model.json", serializeModel({ ...m, layout: {} })) + put("layout.json", layoutText(m)),
    read: () => validateModel({ ...parseModel(get("model.json")), layout: JSON.parse(get("layout.json")) }),
    writeLayout: (m) => put("layout.json", layoutText(m)),
  },
  {
    label: "JSON・テーブルごとに 1 ファイル",
    write: (m) => {
      mkdirSync(path("tables"), { recursive: true });
      let size = put("root.json", serializeModel({ ...m, tables: [], relations: [], layout: {} }));
      size += put("rest.json", JSON.stringify({ relations: m.relations, layout: m.layout }, null, 1));
      for (const t of m.tables) size += put(`tables/${t.name}.json`, `${JSON.stringify(t, null, 1)}\n`);
      return size;
    },
    read: () =>
      validateModel({
        ...JSON.parse(get("root.json")),
        ...JSON.parse(get("rest.json")),
        tables: readdirSync(path("tables")).map((f) => JSON.parse(get(`tables/${f}`))),
      }),
  },
  {
    label: "YAML・1 ファイル",
    maxTables: 1000,
    write: (m) => put("one.yaml", stringifyYaml(m, { aliasDuplicateObjects: false })),
    read: () => validateModel(parseYaml(get("one.yaml"), { maxAliasCount: 0 })),
  },
  {
    label: "参考: 改行なしの JSON",
    write: (m) => put("min.json", JSON.stringify(m)),
    read: () => parseModel(get("min.json")),
  },
];

/** 慣らしのあと、予算の時間だけ繰り返して中央値を取る。1 回が長い処理は 3 回で打ち切る */
function median(run: () => unknown, budgetMs = 500): number {
  const first = performance.now();
  run();
  if (performance.now() - first < budgetMs) for (let i = 0; i < 3; i++) run();
  const times: number[] = [];
  const until = performance.now() + budgetMs;
  while (times.length < 3 || (performance.now() < until && times.length < 200)) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  times.sort((x, y) => x - y);
  return times[times.length >> 1] as number;
}

const ms = (n: number) => (n < 10 ? n.toFixed(1) : n.toFixed(0));
const kb = (n: number) => (n / 1024).toFixed(0);

console.log(`Node.js ${process.version}\n`);
for (const count of [100, 1000, 3000]) {
  const model = generateModel(count);
  const columns = model.tables.reduce((n, t) => n + t.columns.length, 0);
  console.log(`### ${count} テーブル(${columns} カラム、リレーション ${model.relations.length} 本)\n`);
  console.log("| 形式 | サイズ KB | 読み込み+検証 ms | 書き出し ms | 配置だけ変えて保存 ms |");
  console.log("|---|--:|--:|--:|--:|");
  for (const f of formats) {
    if (f.maxTables !== undefined && count > f.maxTables) continue;
    rmSync(path("tables"), { recursive: true, force: true });
    const size = f.write(model);
    const cells = [
      kb(size),
      ms(median(f.read)),
      ms(median(() => f.write(model))),
      ms(median(() => (f.writeLayout ?? f.write)(model))),
    ];
    console.log(`| ${f.label} | ${cells.join(" | ")} |`);
  }
  const text = serializeModel(model);
  const raw = JSON.parse(text);
  console.log(
    `\nJSON・1 ファイルの内訳: JSON.parse ${ms(median(() => JSON.parse(text)))} ms、検証 ${ms(median(() => validateModel(raw)))} ms、文字列化 ${ms(median(() => serializeModel(model)))} ms\n`,
  );
}
rmSync(dir, { recursive: true });
