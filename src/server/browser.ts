// ブラウザの自動起動。コンテナで動かすときは、ホスト側の起動スクリプト ./kasasagi が開く。
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

type Env = Record<string, string | undefined>;

function installed(command: string, env: Env): boolean {
  return (env.PATH ?? "").split(delimiter).some((folder) => {
    if (folder === "") return false;
    try {
      accessSync(join(folder, command), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** ブラウザを開くコマンド。開けない環境では undefined */
export function browserCommand(platform: NodeJS.Platform, env: Env): string | undefined {
  // SSH の先の画面に開いても見えない
  if (env.SSH_CONNECTION) return undefined;
  if (platform === "darwin") return "open";
  if (platform !== "linux") return undefined;
  // 画面がないと、xdg-open は端末の中で動く文字のブラウザを探してしまう
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return undefined;
  return installed("xdg-open", env) ? "xdg-open" : undefined;
}

/** 開く。別の組で動かすので、Ctrl+C でブラウザまで終わらず、終わるのも待たない。開けなくても失敗にしない */
export function openBrowser(command: string, url: string): void {
  // 長く動き続けるので、DB のパスワードを引き継がせない
  const { PGPASSWORD: _pg, MYSQL_PWD: _mysql, ...env } = process.env;
  const child = spawn(command, [url], { env, detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}
