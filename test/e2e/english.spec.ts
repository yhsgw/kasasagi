// 英語の画面。日本語が残らず、日本語の画面よりはみ出すところが増えないこと。言語を足すと、その言語も調べる。
// SHOTS にフォルダを渡すと、画面を PNG で書き出す。人が見て確かめるときに使う。
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { JAPANESE } from "../japanese.ts";
import { expect, test } from "./fixture.ts";
import { openScene, prepare, SCENES } from "./scenes.ts";

const example = await readFile("examples/en/library-views.kasasagi.json", "utf8");
const WIDTHS = [1280, 1024];
const OTHERS = LANGUAGES.filter((l) => l !== "ja");
const { SHOTS } = process.env;

/** 枠からはみ出しているか、「…」で省いているもの。部品の種類ごとに数える */
const overflowing = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    const found: string[] = [];
    // 図の中は、名前の長さで決まるので、印だけを見る
    const parts = [...document.body.querySelectorAll<HTMLElement>("*")].filter(
      (e) => (!e.closest(".react-flow__viewport") || e.closest(".differing")) && e.checkVisibility(),
    );
    const top = document.querySelector("dialog[open]");
    for (const e of parts) {
      if (top && !top.contains(e)) continue;
      // 違いの一覧の行は、選ぶと全文が下に出る
      if (e.closest("[role=option]")) continue;
      const style = getComputedStyle(e);
      const box = e.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      let wide = false;
      if (e instanceof HTMLSelectElement) {
        canvas.font = style.font;
        const text = canvas.measureText(e.selectedOptions[0]?.label ?? "").width;
        // 右端の三角の分を引く
        wide = text > e.clientWidth - Number.parseFloat(style.paddingLeft) * 2 - 14;
      } else if (e instanceof HTMLInputElement) {
        if (!/^(text|search|password|number|)$/.test(e.type)) continue;
        canvas.font = style.font;
        wide = canvas.measureText(e.value || e.placeholder).width > e.clientWidth - 14;
      } else if (style.display !== "inline" && !/auto|scroll/.test(style.overflowX)) {
        wide = e.scrollWidth > e.clientWidth + 1;
      }
      // 送って見られる枠の中のほかは、窓の外に出ない
      let scroller: HTMLElement | null = e.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflow))
        scroller = scroller.parentElement;
      const outside = !scroller && (box.right > innerWidth + 1 || box.left < -1);
      if (!wide && !outside) continue;
      const name = `${e.tagName.toLowerCase()}${[...e.classList].map((c) => `.${c}`).join("")}`;
      found.push(
        `${e.parentElement?.className ?? ""} > ${name}: ${(e.textContent || (e as HTMLInputElement).value || "").trim().slice(0, 60)}`,
      );
    }
    return found;
  });

/** 見える文字と、マウスを乗せたときや読み上げで出る文字 */
const written = (page: Page) =>
  page.evaluate(() => {
    // biome-ignore lint/performance/useDomNodeTextContent: 見えている文字だけを調べるため
    const texts = [document.title, document.body.innerText];
    for (const e of document.body.querySelectorAll("*")) {
      // 言語を選ぶ欄には、いつも、それぞれの言語の名前がある
      if (e.closest(".language")) continue;
      for (const name of [
        "title",
        "aria-label",
        "placeholder",
        "alt",
        "aria-roledescription",
        "aria-description",
      ])
        texts.push(e.getAttribute(name) ?? "");
      if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) texts.push(e.value);
      if (e instanceof HTMLOptionElement) texts.push(e.label);
    }
    return texts.join("\n").split("\n");
  });

for (const [name, open, database] of SCENES) {
  test(`英語の画面: ${name}`, async ({ page, workspace }) => {
    const model = await prepare(workspace, example, database);
    // 言語を替えて何度も開く。前の言語でした編集を、戻すかどうか尋ねる画面を出さない
    await workspace.open(serializeModel(model), { KASASAGI_NO_UNSAVED: "1" });
    await expect(workspace.table("books")).toBeVisible();
    const home = page.url();
    const japanese: Record<number, string[]> = {};
    for (const language of ["ja", ...OTHERS] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openScene({ page, workspace, model }, language, open, home);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        // 幅が変わったあとの描き直しを待つ
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        const found = await overflowing(page);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${language}/${name}-${width}.png` });
        if (language === "ja") japanese[width] = found;
        const base = japanese[width] ?? [];
        const what = `${language} 幅 ${width}: ${found.join("\n")}\n\n日本語:\n${base.join("\n")}`;
        expect(found.length, what).toBeLessThanOrEqual(base.length);
      }
      if (language === "ja") continue;
      const chooser = (text: string) => text === "Language / 言語" || text === "日本語";
      const left = (await written(page)).filter((text) => JAPANESE.test(text) && !chooser(text.trim()));
      expect(left, language).toEqual([]);
    }
  });
}
