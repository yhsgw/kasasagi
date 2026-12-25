// 表示の設定。モデルのファイルには入れず、ブラウザに保存する。
import { useCallback, useState } from "react";
import type { Detail, NameMode } from "../core/geometry.ts";

export interface ViewSettings {
  mode: NameMode;
  detail: Detail;
  /** ビューと、その線を図に出すか */
  views: boolean;
  /** 編集欄の高さ(px)。変えたことがなければ undefined */
  editorHeight?: number | undefined;
}

const KEY = "kasasagi.view";

function load(): ViewSettings {
  let saved: Partial<Record<keyof ViewSettings, unknown>> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    // 保存を禁じているブラウザや、壊れた値では、初期値を使う
  }
  const pick = <T extends string>(value: unknown, allowed: readonly T[]): T =>
    allowed.find((x) => x === value) ?? (allowed[0] as T);
  return {
    mode: pick(saved.mode, ["logical", "physical", "both"]),
    detail: pick(saved.detail, ["all", "keys", "names"]),
    views: saved.views !== false,
    editorHeight: typeof saved.editorHeight === "number" ? saved.editorHeight : undefined,
  };
}

export function useViewSettings(): [ViewSettings, (patch: Partial<ViewSettings>) => void] {
  const [settings, setSettings] = useState(load);
  const change = useCallback((patch: Partial<ViewSettings>) => {
    const next = { ...load(), ...patch };
    setSettings((s) => ({ ...s, ...patch }));
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // 保存できなくても、開いている間は使える
    }
  }, []);
  return [settings, change];
}
