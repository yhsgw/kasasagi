// 開発サーバー。画面(Vite)と API を一緒に起動し、どちらかが終わったら両方を止める。
import { spawn } from "node:child_process";

const file = process.argv[2] ?? "examples/shop.kasasagi.json";
const port = process.env.KASASAGI_DEV_PORT ?? "5173";
const api = [
  "--watch",
  "src/server/cli.ts",
  file,
  "--api-only",
  "--no-open",
  "--port",
  "5199",
  "--public-port",
  port,
];

const children = [
  spawn("node", api, { stdio: "inherit" }),
  spawn("vite", ["--configLoader", "native", "--clearScreen", "false", "--logLevel", "warn"], {
    stdio: "inherit",
  }),
];
const stop = () => {
  for (const c of children) c.kill("SIGTERM");
};
for (const c of children) c.on("exit", stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
