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
      // SQLite の読み取りは 20 秒で打ち切る。それより先にテストが時間切れになると、読み取りの途中で
      // 後片付けが始まり、本当の理由が分からなくなる。混んだ CI で少し遅れただけの失敗も防ぐ
      project("server", { testTimeout: 30_000 }),
      project("db", { testTimeout: 60_000, hookTimeout: 60_000 }),
    ],
  },
});
