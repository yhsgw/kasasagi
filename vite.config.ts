import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const port = Number(process.env.KASASAGI_DEV_PORT ?? 5173);

export default defineConfig({
  root: "src/web",
  base: "./",
  // 依存はイメージの中にあり書き込めないので、キャッシュは一時領域に置く
  cacheDir: "/tmp/vite",
  plugins: [react()],
  // ローカルで動かすだけなので、1 つの大きなファイルで構わない
  build: { outDir: "../../dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: {
    // コンテナの中では広く待ち受ける。ホスト側の公開は compose.yaml で 127.0.0.1 に限る
    host: "0.0.0.0",
    port,
    strictPort: true,
    fs: { allow: ["../..", "/work/node_modules"] },
    // Host と Origin はそのまま渡し、サーバー側の確認を開発時も有効にする
    proxy: { "^/api/": { target: "http://127.0.0.1:5199", changeOrigin: false } },
  },
});
