// 1 つのモデルだけを渡して起動したのと同じ形の、テスト用のサーバー。
import type { Database } from "../../src/core/model.ts";
import { type AppOptions, createApp } from "../../src/server/app.ts";
import { Places } from "../../src/server/places.ts";

export async function openApp(
  file: string,
  options: Omit<AppOptions, "places"> & { database?: Database },
): Promise<{ app: ReturnType<typeof createApp>; id: string }> {
  const { database, ...rest } = options;
  const places = new Places();
  const { id } = await places.addFile(file, { database });
  return { app: createApp({ places, ...rest }), id };
}
