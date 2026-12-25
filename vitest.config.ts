import { defineConfig } from "vitest/config";

const project = (name: string, extra = {}) => ({
  cacheDir: "/tmp/vite",
  test: { name, include: [`test/${name}/**/*.test.ts`], environment: "node" as const, ...extra },
});

export default defineConfig({
  cacheDir: "/tmp/vite",
  test: {
    // 依存はイメージの中にあり書き込めないので、キャッシュは一時領域に置く
    fsModuleCachePath: "/tmp/vitest",
    maxWorkers: 2,
    reporters: ["dot"],
    // 比べる相手のファイルを、テストのついでに作ったり書き換えたりしない
    update: "none",
    projects: [
      project("unit"),
      project("server"),
      project("db", { testTimeout: 60_000, hookTimeout: 60_000 }),
    ],
  },
});
