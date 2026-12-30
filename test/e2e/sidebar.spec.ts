// 左の欄。input や select のもとの幅は、画面の文字のフォントで変わる。どのフォントでも、欄に収まること。
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { translator } from "../../src/i18n/message.ts";
import { exampleText, expect, test } from "./fixture.ts";

for (const language of LANGUAGES)
  test(`絞り込みの欄のもとの幅が広くても、ボタンと欄が左の欄に収まる(${language})`, async ({
    page,
    workspace,
  }) => {
    const t = translator(language);
    await workspace.open(exampleText);
    await page.evaluate((l) => localStorage.setItem("kasasagi.lang", l), language);
    await page.reload();
    const filter = page.getByLabel(t("sidebar.find"));
    await expect(filter).toBeVisible();

    // フォントに頼らないよう、もとの幅を size で広げ、欄より広くなったことを先に確かめる
    const [own, room] = await filter.evaluate((e: HTMLInputElement) => {
      e.size = 60;
      e.style.width = "max-content";
      const own = e.offsetWidth;
      e.style.width = "";
      return [own, (e.closest(".sidebar") as HTMLElement).clientWidth];
    });
    expect(own).toBeGreaterThan(room as number);

    const parts = [
      page.getByRole("button", { name: t("sidebar.addTable"), exact: true }),
      page.getByRole("button", { name: t("sidebar.addView"), exact: true }),
      filter,
    ];
    for (const part of parts) {
      const { left, right, cut } = await part.evaluate((e) => {
        const [box, side] = [e, e.closest(".sidebar") as Element].map((x) => x.getBoundingClientRect());
        return {
          left: (box as DOMRect).left - (side as DOMRect).left,
          right: (side as DOMRect).right - (box as DOMRect).right,
          cut: e.scrollWidth - e.clientWidth,
        };
      });
      // 左右の余白は 10px。右には、ほかに境の線がある
      expect(left, String(part)).toBeGreaterThanOrEqual(10);
      expect(right, String(part)).toBeGreaterThanOrEqual(10);
      // 文字も、ボタンの中に収まっている
      expect(cut, String(part)).toBeLessThanOrEqual(0);
    }
  });
