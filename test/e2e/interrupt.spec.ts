// 答えを待つ間、入力の途中、確認の途中に、別の操作やほかの変更が割り込んだとき。
// 編集、ほかの人の変更、見ていない内容を、黙って失ったり、上書きしたりしないことを確かめる。
//
// 順番は時間で待たずに作る。要求は holdLater で止め、放したあとは、画面が描き終えるまで待つ。
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type Database, emptyModel, type Model } from "../../src/core/model.ts";
import { API, exampleText, expect, holdLater, interceptLater, test, type Workspace } from "./fixture.ts";

const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const status = (page: Page) => page.getByTestId("status");
const notice = (page: Page) => page.locator(".notice");
const bar = (page: Page) => page.getByRole("region", { name: "ファイルの変更" });
const conflict = (page: Page) => page.getByRole("dialog", { name: "ファイルが他で変更されています" });
const overwrite = (page: Page) => button(conflict(page), "こちらの内容で上書きする");
const undo = (page: Page) => button(page, "元に戻す");
const redo = (page: Page) => button(page, "やり直す");

/** 画面は、続けて遅いときには 5 秒まで間を空けて、ファイルの版をたずねる。それより長く待つ */
const PATIENT = { timeout: 15_000 };
// 版をたずねる間隔を何度か待つものがあり、混んだ環境では時間がかかる
test.beforeEach(() => test.slow());

/** ほかの人の変更。自分が触らない所を変える */
const THEIRS = exampleText.replace("メールアドレス", "連絡先");
const THEIRS_LATER = exampleText.replace("メールアドレス", "あとの連絡先");

async function select(workspace: Workspace, name: string): Promise<void> {
  await workspace.table(name).click({ position: { x: 40, y: 10 } });
  await expect(field(workspace.page, "テーブルの物理名")).toHaveValue(name);
}
/** 注文の論理名を変える。保存はしない */
async function editOrders(workspace: Workspace, logicalName = "受注"): Promise<void> {
  const { page } = workspace;
  await select(workspace, "orders");
  await field(page, "テーブルの論理名").fill(logicalName);
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("未保存の変更あり");
}
/** 押せなければ何もしない。押せるようになるまで待つと、その間に見たことになり、確かめたい順番が変わる */
const pressNow = (target: Locator) => target.evaluate((e: HTMLElement) => e.click());
/** 保存できたか、断られたかの、どちらかの知らせが出るまで待つ */
const answered = (page: Page) => expect(notice(page)).toContainText(/保存しました|保存していません/);

test.describe("保存しようとしたら、ほかで変更されていたとき", () => {
  /** 比べる計算は、画面が一度手を空けてから(setTimeout の 0 ミリ秒で)始まる。その前で止められるようにする */
  async function holdComparing(page: Page) {
    await page.addInitScript(() => {
      let held: (() => void)[] | undefined;
      const later = window.setTimeout.bind(window);
      window.setTimeout = ((f: () => void, ms?: number, ...rest: unknown[]) =>
        held && ms === 0 ? held.push(f) : later(f, ms, ...rest)) as typeof window.setTimeout;
      const comparing = {
        hold: () => {
          held = [];
        },
        count: () => held?.length ?? 0,
        release: () => {
          const waiting = held ?? [];
          held = undefined;
          for (const f of waiting) f();
        },
      };
      Object.assign(window, { comparing });
    });
    const call = (what: "hold" | "count" | "release") =>
      page.evaluate(
        (what) =>
          (window as unknown as { comparing: Record<string, () => number | undefined> }).comparing[what]?.(),
        what,
      );
    return {
      start: () => call("hold"),
      caught: () => expect.poll(() => call("count")).toBe(1),
      release: () => call("release"),
    };
  }

  /** 見ていない版を上書きしようとしたあと。ほかの人の変更が残り、見たあとなら上書きでき、元に戻せる */
  async function seeThenOverwrite(workspace: Workspace, theirs: string): Promise<void> {
    const { page } = workspace;
    await expect(conflict(page).getByRole("option").filter({ hasText: "連絡先" })).toHaveCount(1);
    await expect(workspace.table("orders")).toContainText("受注");
    expect(await workspace.read()).toBe(theirs);
    await overwrite(page).click();
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toContain('"受注"');
    await undo(page).click();
    await expect(workspace.table("orders")).toContainText("注文");
  }

  test("違いを読めなかったファイルがあとで直っても、直った内容を見るまでは、上書きしない", async ({
    workspace,
    page,
  }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, "{ 書きかけ");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("alert")).toContainText("違いを出せません");

    reading.start("request");
    await writeFile(workspace.path, THEIRS);
    await pressNow(overwrite(page));
    await reading.caught(PATIENT);
    await reading.release();
    expect(await workspace.read()).toBe(THEIRS);
    await seeThenOverwrite(workspace, THEIRS);
  });

  test("違いを見ている間にまた変わったら、新しい違いが一覧に出るまでは、上書きしない", async ({
    workspace,
    page,
  }) => {
    const comparing = await holdComparing(page);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);

    await writeFile(workspace.path, THEIRS_LATER);
    await comparing.start();
    await overwrite(page).click();
    await comparing.caught();
    // 新しい内容は読み終えたが、一覧はまだ前のまま
    await expect(conflict(page)).toContainText("もう一度確かめてください");
    await expect(conflict(page)).not.toContainText("あとの連絡先");
    await pressNow(overwrite(page));
    await workspace.settled();
    await comparing.release();
    expect(await workspace.read()).toBe(THEIRS_LATER);
    await expect(conflict(page)).toContainText("あとの連絡先");
    await seeThenOverwrite(workspace, THEIRS_LATER);
  });

  test("違いを出せない理由を見たあとなら上書きできる。見たあとに変わったら、次の理由が出るまでは、上書きしない", async ({
    workspace,
    page,
  }) => {
    /** DB の種類が違うので、読めるが、比べられない */
    const other = (name: string) =>
      serializeModel({
        ...emptyModel(name, "mysql"),
        tables: [{ name, columns: [{ name: "id", type: "bigint" }] }],
        layout: { [name]: { x: 0, y: 0 } },
      });
    const comparing = await holdComparing(page);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, other("first"));
    await page.keyboard.press("ControlOrMeta+s");
    const reason = conflict(page)
      .getByRole("alert")
      .filter({ hasText: "DB の種類が変わったので、比べられません" });
    await expect(reason).toBeVisible();

    await writeFile(workspace.path, other("second"));
    await comparing.start();
    await overwrite(page).click();
    await comparing.caught();
    await expect(overwrite(page)).toBeDisabled();
    expect(await workspace.read()).toBe(other("second"));
    await comparing.release();
    await expect(reason).toBeVisible();
    await overwrite(page).click();
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toBe(exampleText.replace('"注文"', '"受注"'));
  });

  test("見たあとに変わっていたら、読み直して比べ終えるまでは、上書きを押せない", async ({
    workspace,
    page,
  }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    await writeFile(workspace.path, THEIRS_LATER);
    reading.start("request");
    await overwrite(page).click();
    await reading.caught(PATIENT);
    await expect(overwrite(page)).toBeDisabled();
    await reading.release();
    await expect(conflict(page)).toContainText("あとの連絡先");
    await expect(overwrite(page)).toBeEnabled();
    expect(await workspace.read()).toBe(THEIRS_LATER);
  });

  test("違いを読み終えるまでは、上書きを押せない", async ({ workspace, page }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    await page.keyboard.press("Escape");
    // 図の側も新しい内容を読み終えるまで待つ。その要求を、衝突の画面のものと取り違えて止めないため
    await expect(bar(page)).toContainText("保存していない編集があるので", PATIENT);

    reading.start("answer");
    await button(bar(page), "違いを見る…").click();
    await reading.caught();
    await expect(overwrite(page)).toBeDisabled();
    await expect(conflict(page)).toContainText("比べています");
    await reading.release();
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    await expect(overwrite(page)).toBeEnabled();
    expect(await workspace.read()).toBe(THEIRS);
  });

  test("上書きの答えを待つ間は、もう一度押せず、ほかの残し方も選べない", async ({ workspace, page }) => {
    const saving = await holdLater(workspace, "PUT", API.model);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);

    saving.start("request");
    await overwrite(page).click();
    await saving.caught();
    await expect(overwrite(page)).toBeDisabled();
    await expect(button(conflict(page), "こちらの内容を別名で保存する…")).toBeDisabled();
    await expect(button(conflict(page), "こちらの編集を捨てて、読み込み直す")).toBeDisabled();
    expect(await workspace.read()).toBe(THEIRS);
    await saving.release();
    await expect(conflict(page)).toHaveCount(0);
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toBe(exampleText.replace('"注文"', '"受注"'));
  });
});

test.describe("編集を捨てて読み込み直すのを待つとき", () => {
  /** 衝突の画面で、編集を捨てて読み込み直すほうを選び、その答えを止める */
  async function discardHeld(workspace: Workspace) {
    const { page } = workspace;
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    // 図の側も新しい内容を読み終えるまで待つ。その要求を、読み込み直しと取り違えて止めないため
    await expect(bar(page)).toContainText("保存していない編集があるので", PATIENT);
    reading.start("request");
    await button(conflict(page), "こちらの編集を捨てて、読み込み直す").click();
    await reading.caught();
    return reading;
  }

  test("何もしなければ、編集を捨てて、ほかの人の内容になる。待つ間は、上書きを押せない", async ({
    workspace,
    page,
  }) => {
    const reading = await discardHeld(workspace);
    await expect(overwrite(page)).toBeDisabled();
    await reading.release();
    await expect(conflict(page)).toHaveCount(0);
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(workspace.table("orders")).toContainText("注文");
    await expect(status(page)).toHaveText("保存済み");
    await expect(bar(page)).toHaveCount(0);
    expect(await workspace.read()).toBe(THEIRS);
  });

  test("画面を閉じただけなら、選んだとおりに、ほかの人の内容になる", async ({ workspace, page }) => {
    const reading = await discardHeld(workspace);
    await page.keyboard.press("Escape");
    await expect(conflict(page)).toHaveCount(0);
    await reading.release();
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(status(page)).toHaveText("保存済み");
  });

  test("図の配置だけを変えていたときに画面を閉じても、選んだとおりに、ほかの人の内容と配置になる", async ({
    workspace,
    page,
  }) => {
    const asking = await holdLater(workspace, "GET", API.revision);
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(exampleText);
    const place = await workspace.table("orders").boundingBox();
    await workspace.drag("orders", 60, 40);
    await expect(status(page)).toHaveText("未保存の変更あり");
    // 配置だけの変更なら、ほかの変更は自動で反映される。その前に、衝突の画面で捨てるほうを選ぶ
    asking.start("request");
    await asking.caught(PATIENT);
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option").filter({ hasText: "連絡先" })).toHaveCount(1);
    reading.start("request");
    await button(conflict(page), "こちらの編集を捨てて、読み込み直す").click();
    await reading.caught();
    await page.keyboard.press("Escape");
    await expect(conflict(page)).toHaveCount(0);
    const answer = page.waitForResponse(API.revision);
    await asking.release();
    await (await answer).finished();
    await workspace.settled();

    await reading.release();
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(status(page)).toHaveText("保存済み");
    await expect(undo(page)).toBeDisabled();
    expect(await workspace.table("orders").boundingBox()).toEqual(place);
    await expect(bar(page)).toHaveCount(0);
  });

  test("画面を閉じて編集を続けたら、前の編集も残り、反映していないことを知らせる", async ({
    workspace,
    page,
  }) => {
    const reading = await discardHeld(workspace);
    await page.keyboard.press("Escape");
    await button(page, "テーブルを追加").click();
    await expect(workspace.table("table_1")).toBeVisible();
    await reading.release();
    await expect(workspace.table("table_1")).toBeVisible();
    await expect(workspace.table("orders")).toContainText("受注");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await expect(bar(page)).toContainText("保存していない編集があるので");
    expect(await workspace.read()).toBe(THEIRS);
    await undo(page).click();
    await undo(page).click();
    await expect(workspace.table("orders")).toContainText("注文");
  });

  test("画面を閉じて続きの文字を打ったら、確定前でも、前の編集と一緒に残る", async ({ workspace, page }) => {
    const reading = await discardHeld(workspace);
    await page.keyboard.press("Escape");
    const name = field(page, "テーブルの論理名");
    await name.click();
    await name.press("End");
    await page.keyboard.type("の続き");
    await reading.release();
    await expect(name).toHaveValue("受注の続き");
    await expect(workspace.table("orders")).toContainText("受注");
    await name.press("Enter");
    await expect(workspace.table("orders")).toContainText("受注の続き");
    expect(await workspace.read()).toBe(THEIRS);
  });

  test("画面を開いたまま元に戻したら、読み込み直さずに、もう一度選べる", async ({ workspace, page }) => {
    const reading = await discardHeld(workspace);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(workspace.table("orders")).toContainText("注文");
    await reading.release();
    await expect(conflict(page).getByRole("option")).toHaveCount(1);
    await expect(redo(page)).toBeEnabled();
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await button(conflict(page), "こちらの編集を捨てて、読み込み直す").click();
    await expect(conflict(page)).toHaveCount(0);
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(status(page)).toHaveText("保存済み");
  });
});

test.describe("まだ確定していない入力があるとき", () => {
  /** 読み直そうとする。ブラウザが確認を出したら、やめる。確認が出たかを返す */
  async function asksBeforeReload(page: Page): Promise<boolean> {
    const asked = Promise.race([
      page.waitForEvent("dialog").then(async (d) => {
        await d.dismiss();
        return true;
      }),
      page.waitForEvent("load").then(() => false),
    ]);
    await page.evaluate(() => void setTimeout(() => location.reload(), 1));
    return asked;
  }

  test("打ちかけの文字だけがあるときも、読み直す前に確認が出て、やめれば文字が残る", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    const comment = field(page, "テーブルのコメント");
    await comment.click();
    await page.keyboard.type("書いている途中の説明");
    const asked = await asksBeforeReload(page);
    expect(asked).toBe(true);
    await expect(comment).toHaveValue("書いている途中の説明");
    expect(await workspace.read()).toBe(exampleText);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toContain("書いている途中の説明");
    await undo(page).click();
    await expect(comment).toHaveValue("");
  });

  test("確定して保存していない編集があるときは、読み直す前に確認が出て、やめれば編集が残る", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await editOrders(workspace);
    expect(await asksBeforeReload(page)).toBe(true);
    await expect(workspace.table("orders")).toContainText("受注");
    expect(await workspace.read()).toBe(exampleText);
    await undo(page).click();
    await expect(status(page)).toHaveText("保存済み");
    expect(await asksBeforeReload(page)).toBe(false);
  });

  test("断られた文字だけが残っているときも、読み直す前に確認が出る。取り消せば出ない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    const name = field(page, "email の物理名");
    await name.fill("id");
    await page.keyboard.press("Tab");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    expect(await asksBeforeReload(page)).toBe(true);
    await expect(name).toHaveValue("id");
    await name.focus();
    await page.keyboard.press("Escape");
    await expect(name).toHaveValue("email");
    expect(await asksBeforeReload(page)).toBe(false);
  });

  test("元と同じ文字に戻したときと、検索の欄に文字があるだけのときは、確認が出ない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    const name = field(page, "テーブルの論理名");
    await name.fill("受注");
    await name.fill("注文");
    await expect(name).toBeFocused();
    expect(await asksBeforeReload(page)).toBe(false);
    await expect(status(page)).toHaveText("保存済み");
    await field(page, "テーブルを探す").fill("ord");
    expect(await asksBeforeReload(page)).toBe(false);
  });

  test("使えない名前を打ってすぐ保存しても、古い名前では保存せず、理由を示して、その欄に戻る", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await editOrders(workspace);
    await select(workspace, "customers");
    const name = field(page, "email の物理名");
    await name.click();
    await name.fill("id");
    await page.keyboard.press("ControlOrMeta+s");
    await answered(page);
    await workspace.settled();
    expect(await workspace.read()).toBe(exampleText);
    await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("id");

    await name.fill("mail");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toContain('"mail"');
    expect(await workspace.read()).toContain('"受注"');
    await undo(page).click();
    await expect(name).toHaveCount(1);
  });

  test("断られた文字が残っているときは、別名でも保存せず、理由を示す", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    const name = field(page, "email の物理名");
    await name.fill("id");
    await page.keyboard.press("Enter");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await page.locator(".file-name").click();
    await page.getByRole("menuitem", { name: "別名で保存…" }).click();
    // メニューを選んだときに断っても、保存を押したときに断ってもよい
    const save = button(page, "ここに保存して開く");
    const refused = notice(page).filter({ hasText: "カラム「id」は、すでにあります" });
    await expect(save.or(refused).first()).toBeVisible();
    if (await save.isVisible()) {
      await save.click();
      await expect(notice(page)).toContainText(/に保存し|カラム「id」は、すでにあります/);
    }
    expect(await readdir(dirname(workspace.path))).toEqual([basename(workspace.path)]);
    await expect(refused).toBeVisible();
    await expect(name).toHaveValue("id");
    expect(await workspace.read()).toBe(exampleText);
  });

  test("保存の答えを待つ間に打った文字は、保存した内容に混ざらず、保存していない編集として残る", async ({
    workspace,
    page,
  }) => {
    const saving = await holdLater(workspace, "PUT", API.model);
    await workspace.open(exampleText);
    await editOrders(workspace);
    saving.start("answer");
    await page.keyboard.press("ControlOrMeta+s");
    await saving.caught();
    const comment = field(page, "テーブルのコメント");
    await comment.fill("続き");
    await comment.blur();
    await saving.release();
    await expect(status(page)).toHaveText("未保存の変更あり");
    expect(await workspace.read()).toBe(exampleText.replace('"注文"', '"受注"'));
    await undo(page).click();
    await expect(status(page)).toHaveText("保存済み");
    await redo(page).click();
    await workspace.save();
    expect(await workspace.read()).toContain("続き");
  });
});

test.describe("取り込みの途中", () => {
  const before = serializeModel({
    ...emptyModel("前からある図", "sqlite"),
    tables: [{ name: "kept", columns: [{ name: "id", type: "integer" }] }],
    layout: { kept: { x: 0, y: 0 } },
  });
  /** 定義を書いたファイルから取り込み、その要求を止める。first は、開いたあと、取り込む前にすること */
  async function importHeld(workspace: Workspace, definition: string, first?: () => Promise<void>) {
    const { page } = workspace;
    const importing = await holdLater(workspace, "POST", API.import);
    await workspace.open(before);
    await expect(workspace.table("kept")).toBeVisible();
    await first?.();
    const path = join(dirname(workspace.path), "schema.sql");
    await writeFile(path, definition);
    await button(page, "DB から取り込む").click();
    await page.getByLabel("読むファイル").setInputFiles(path);
    importing.start("request");
    await button(page, "置き換えて取り込む").click();
    await importing.caught();
    await expect(workspace.table("kept")).toBeVisible();
    return importing;
  }
  const TABLE = "CREATE TABLE imported (id INTEGER PRIMARY KEY);";

  test("画面を閉じたら、読み終えても、図を置き換えない", async ({ workspace, page }) => {
    const importing = await importHeld(workspace, TABLE);
    await button(page, "閉じる").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await importing.release();
    expect(await workspace.table("imported").count()).toBe(0);
    await expect(workspace.table("kept")).toBeVisible();
    await expect(status(page)).toHaveText("保存済み");
    await expect(undo(page)).toBeDisabled();
    expect(await workspace.read()).toBe(before);
  });

  test("置き換えずに比べるほうへ移ったら、読み終えても、図を置き換えない", async ({ workspace, page }) => {
    const importing = await importHeld(workspace, TABLE);
    await button(page, "今のモデルと比べて取り入れる").click();
    const dialog = page.getByRole("dialog", { name: "比べる" });
    await expect(dialog).toBeVisible();
    await importing.release();
    await expect(dialog).toBeVisible();
    await expect(workspace.table("kept")).toBeVisible();
    await expect(workspace.table("imported")).toHaveCount(0);
    await expect(status(page)).toHaveText("保存済み");
  });

  test("画面を開いたまま待つと置き換わり、1 回で元に戻せる", async ({ workspace, page }) => {
    const importing = await importHeld(workspace, TABLE);
    await importing.release();
    await expect(page.getByText("テーブル 1 件、リレーション 0 件を取り込みました。")).toBeVisible();
    await button(page, "閉じる").click();
    await expect(workspace.table("imported")).toBeVisible();
    await expect(workspace.table("kept")).toHaveCount(0);
    expect(await workspace.read()).toBe(before);
    await undo(page).click();
    await expect(workspace.table("kept")).toBeVisible();
    await expect(status(page)).toHaveText("保存済み");
  });

  test("保存の答えより先に取り込みが終わっても、ファイルには取り込む前の編集が入り、元に戻せる", async ({
    workspace,
    page,
  }) => {
    const saving = await holdLater(workspace, "PUT", API.model);
    const importing = await importHeld(workspace, TABLE, async () => {
      await button(page, "テーブルを追加").click();
      await expect(workspace.table("table_1")).toBeVisible();
      saving.start("request");
      await page.keyboard.press("ControlOrMeta+s");
      await saving.caught();
    });
    await importing.release();
    await expect(workspace.table("imported")).toBeVisible();
    await expect(status(page)).toHaveText("保存中…");
    await saving.release();
    await expect(status(page)).toHaveText("未保存の変更あり");
    const names = parseModel(await workspace.read()).tables.map((t) => t.name);
    expect(names).toEqual(["kept", "table_1"]);
    await button(page, "閉じる").click();
    await undo(page).click();
    await expect(workspace.table("table_1")).toBeVisible();
    await expect(status(page)).toHaveText("保存済み");
  });

  test("画面を閉じたあとで失敗が届いても、何も変わらない", async ({ workspace, page }) => {
    const importing = await importHeld(workspace, "定義ではない文章");
    await button(page, "閉じる").click();
    await importing.release();
    await expect(workspace.table("kept")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(undo(page)).toBeDisabled();
    expect(await workspace.read()).toBe(before);
  });
});

test.describe("新しいモデルの DB を選ぶとき", () => {
  const saved = async (workspace: Workspace): Promise<Database> =>
    parseModel(await workspace.read()).database;

  test("選んでいる途中で保存しても、画面とファイルの DB が食い違わない", async ({ workspace, page }) => {
    await workspace.open(undefined, {}, []);
    await page.getByRole("radio", { name: "MySQL" }).check();
    await page.keyboard.press("ControlOrMeta+s");
    await workspace.settled();
    const start = button(page, "始める");
    if (await start.isVisible()) await start.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
    // 保存したと言うなら MySQL のファイルがあり、言わないなら、保存すればそうなる
    const claimed = (await status(page).innerText()) === "保存済み";
    if (claimed) expect(await saved(workspace)).toBe("mysql");
    else await page.keyboard.press("ControlOrMeta+s");
    await expect(status(page)).toHaveText("保存済み");
    expect(await saved(workspace)).toBe("mysql");
    await expect(undo(page)).toBeDisabled();
  });

  test("選び終えてから保存すると、選んだ DB のファイルになる", async ({ workspace, page }) => {
    await workspace.open(undefined, {}, []);
    await page.getByRole("radio", { name: "MySQL" }).check();
    await button(page, "始める").click();
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
    await expect(status(page)).toHaveText("新規(未保存)");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(status(page)).toHaveText("保存済み");
    expect(await saved(workspace)).toBe("mysql");
  });
});

test.describe("ほかで DB の種類が変わったファイルを開き直す途中", () => {
  const small = (database: Database, name: string): string =>
    serializeModel({
      ...emptyModel("小さい図", database),
      tables: [{ name, columns: [{ name: "id", type: "bigint" }] }],
      layout: { [name]: { x: 0, y: 0 } },
    });

  /** 開き直しを止めて、その間にテーブルを足す */
  async function addWhileReopening(workspace: Workspace) {
    const { page } = workspace;
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(small("postgresql", "ours"));
    await expect(workspace.table("ours")).toBeVisible();
    await writeFile(workspace.path, small("mysql", "theirs"));
    await expect(bar(page)).toContainText("ファイルの DB の種類が変わりました。", PATIENT);
    reading.start("request");
    await button(bar(page), "開き直す").click();
    await reading.caught();
    await button(page, "テーブルを追加").click();
    await expect(workspace.table("table_1")).toBeVisible();
    return reading;
  }

  test("読んでいる間にした編集は、読み終えても失われない", async ({ workspace, page }) => {
    const reading = await addWhileReopening(workspace);
    await reading.release();
    expect(await workspace.table("table_1").count()).toBe(1);
    await expect(status(page)).toHaveText("未保存の変更あり");
    expect(await workspace.read()).toBe(small("mysql", "theirs"));
    await undo(page).click();
    await expect(workspace.table("table_1")).toHaveCount(0);
    await expect(workspace.table("ours")).toBeVisible();
  });

  /** 開き直しを止めて、その間に、確定しないで文字を打つ */
  async function typeWhileReopening(workspace: Workspace) {
    const { page } = workspace;
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(small("postgresql", "ours"));
    await expect(workspace.table("ours")).toBeVisible();
    await writeFile(workspace.path, small("mysql", "theirs"));
    await expect(bar(page)).toContainText("ファイルの DB の種類が変わりました。", PATIENT);
    reading.start("request");
    await button(bar(page), "開き直す").click();
    await reading.caught();
    await select(workspace, "ours");
    await field(page, "テーブルのコメント").click();
    await page.keyboard.type("長い説明");
    return reading;
  }

  test("読んでいる間に打った、確定前の文字は、読み終えても失われず、そのまま続けて打てる", async ({
    workspace,
    page,
  }) => {
    const reading = await typeWhileReopening(workspace);
    await reading.release();
    const comment = field(page, "テーブルのコメント");
    await expect(comment).toBeFocused();
    await page.keyboard.type("の続き");
    await expect(comment).toHaveValue("長い説明の続き");
    await comment.blur();
    await expect(status(page)).toHaveText("未保存の変更あり");
    await expect(bar(page)).toContainText("保存していない編集があるので", PATIENT);
    expect(await workspace.read()).toBe(small("mysql", "theirs"));
    // 取り消せば、もう一度開き直せる
    await undo(page).click();
    await button(bar(page), "開き直す").click(PATIENT);
    await expect(workspace.table("theirs")).toBeVisible();
  });

  test("読むのに失敗しても、その間に打った、確定前の文字は失われない", async ({ workspace, page }) => {
    const reading = await typeWhileReopening(workspace);
    await writeFile(workspace.path, "{ 書きかけ");
    await reading.release();
    await expect(notice(page)).toContainText("編集は、このタブに残っています");
    await expect(field(page, "テーブルのコメント")).toHaveValue("長い説明");
  });

  test("読むのに失敗したら、その間にした編集は残り、元に戻せる", async ({ workspace, page }) => {
    const reading = await addWhileReopening(workspace);
    await writeFile(workspace.path, "{ 書きかけ");
    await reading.release();
    await expect(notice(page)).toContainText("読めません");
    await expect(workspace.table("table_1")).toBeVisible();
    await expect(status(page)).toHaveText("未保存の変更あり");
    await undo(page).click();
    await expect(workspace.table("table_1")).toHaveCount(0);
    await expect(workspace.table("ours")).toBeVisible();
    expect(await workspace.read()).toBe("{ 書きかけ");
  });
});

test.describe("SELECT 文から読み取ったカラムを確かめているとき", () => {
  const model: Model = {
    ...emptyModel("ビュー", "postgresql"),
    views: [{ name: "v", sql: ["SELECT 1 AS a"], columns: [{ name: "a", comment: "大事な説明" }] }],
    layout: { v: { x: 0, y: 0 } },
  };
  /** SELECT 文を書き換えて、カラムを読み取る */
  async function readColumns(workspace: Workspace): Promise<Locator> {
    const { page } = workspace;
    await workspace.open(serializeModel(model));
    await page.getByRole("navigation").getByRole("button", { name: "v", exact: true }).click();
    await field(page, "SELECT 文").fill("SELECT 1 AS b");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await button(page, "SELECT 文から読み取る").click();
    const accept = button(page.getByRole("dialog"), "この内容にする");
    await expect(accept).toBeVisible();
    return accept;
  }
  /** 保存した、SELECT 文の出すカラムと、カラムの一覧 */
  async function savedView(workspace: Workspace) {
    const { page } = workspace;
    await page.keyboard.press("ControlOrMeta+s");
    await expect(status(page)).toHaveText("保存済み");
    await workspace.settled();
    const [view] = parseModel(await workspace.read()).views;
    return { sql: view?.sql, columns: view?.columns };
  }
  const OLD = { sql: model.views[0]?.sql, columns: model.views[0]?.columns };
  const NEW = { sql: ["SELECT 1 AS b"], columns: [{ name: "b" }] };

  test("確認の画面が開いている間は、Ctrl+Z もやり直しも図に効かず、閉じれば効く", async ({
    workspace,
    page,
  }) => {
    const accept = await readColumns(workspace);
    const dialog = page.getByRole("dialog");
    await expect(accept).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    // 画面の中の何もない所を押して、フォーカスが欄にもボタンにもないとき
    await dialog.getByRole("heading").click();
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("Delete");
    await workspace.settled();
    await expect(accept).toBeVisible();
    await accept.click();
    await expect(dialog).toHaveCount(0);
    expect(await savedView(workspace)).toEqual(NEW);

    // 閉じれば、どちらも効く。やり直せる所で開いたときも、画面の中からはやり直せない
    await page.keyboard.press("ControlOrMeta+z");
    await expect(field(page, "b の物理名")).toHaveCount(0);
    await button(page, "SELECT 文から読み取る").click();
    await expect(accept).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.keyboard.press("ControlOrMeta+y");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(field(page, "a の物理名")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(field(page, "b の物理名")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    expect(await savedView(workspace)).toEqual(OLD);
  });

  test("確認の画面が開いている間も、ブラウザの「戻る」などのキーは起こさない", async ({
    workspace,
    page,
  }) => {
    await readColumns(workspace);
    await page.evaluate(() => {
      const passed: string[] = [];
      Object.assign(window, { passed });
      window.addEventListener("keydown", (e) => {
        if (!e.defaultPrevented && !["Alt", "Control", "Meta"].includes(e.key)) passed.push(e.key);
      });
    });
    for (const key of ["Alt+ArrowLeft", "Alt+ArrowRight", "Control+k"]) await page.keyboard.press(key);
    expect(await page.evaluate(() => (window as unknown as { passed: string[] }).passed)).toEqual([]);
    await expect(page.getByRole("dialog")).toHaveCount(1);
  });

  test("確認の画面の名前の欄では、Ctrl+Z とやり直しが、打った文字だけに効く", async ({ workspace, page }) => {
    await readColumns(workspace);
    const name = page.getByRole("dialog").getByRole("textbox");
    await name.press("End");
    await page.keyboard.type("_id");
    await expect(name).toHaveValue("b_id");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(name).toHaveValue("b");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(name).toHaveValue("b_id");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await savedView(workspace)).toEqual({ sql: NEW.sql, columns: [{ name: "b_id" }] });
  });

  test("入れたカラムは、消えた説明も含めて、1 回で元に戻せる", async ({ workspace, page }) => {
    const accept = await readColumns(workspace);
    await accept.click();
    expect(await savedView(workspace)).toEqual(NEW);
    await undo(page).click();
    expect(await savedView(workspace)).toEqual({ ...OLD, sql: NEW.sql });
    await undo(page).click();
    expect(await savedView(workspace)).toEqual(OLD);
  });
});

test.describe("別名で保存する途中", () => {
  /** 編集してから別名で保存し、答えを待つ間に、その画面を閉じる */
  async function saveAsHeld(workspace: Workspace) {
    const { page } = workspace;
    const creating = await holdLater(workspace, "POST", API.create);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await page.locator(".file-name").click();
    await page.getByRole("menuitem", { name: "別名で保存…" }).click();
    await expect(field(page, "新しいファイルの名前")).toHaveValue("shop-2");
    creating.start("request");
    const tab = page.context().waitForEvent("page");
    await button(page, "ここに保存して開く").click();
    await creating.caught();
    await tab;
    await page.bringToFront();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    return creating;
  }
  /** 新しいファイルには編集が入り、元のファイルとタブの編集は、そのまま残る */
  async function bothRemain(workspace: Workspace): Promise<void> {
    const { page } = workspace;
    const made = await readFile(join(dirname(workspace.path), "shop-2.kasasagi.json"), "utf8");
    expect(made).toContain('"受注"');
    expect(await workspace.read()).toBe(exampleText);
    await expect(status(page)).toHaveText("未保存の変更あり");
    await undo(page).click();
    await expect(status(page)).toHaveText("保存済み");
  }

  test("待つ間に開いた別の画面は、保存が終わっても閉じない", async ({ workspace, page }) => {
    const creating = await saveAsHeld(workspace);
    await page.keyboard.press("ControlOrMeta+k");
    const search = page.getByRole("dialog");
    await expect(search).toBeVisible();
    await page.keyboard.type("customers");
    await creating.release();
    await expect(notice(page)).toContainText("shop-2.kasasagi.json に保存し");
    await workspace.settled();
    expect(await search.count()).toBe(1);
    await expect(search.getByRole("combobox")).toHaveValue("customers");
    await page.keyboard.press("Escape");
    await bothRemain(workspace);
  });

  test("画面を閉じても保存は終わり、そのことを知らせる。元のファイルと編集は変わらない", async ({
    workspace,
    page,
  }) => {
    const creating = await saveAsHeld(workspace);
    await creating.release();
    await expect(notice(page)).toContainText("shop-2.kasasagi.json に保存し");
    await bothRemain(workspace);
  });
});

test("新しく作る画面を閉じたあとに開いた別の画面は、作り終えても閉じない", async ({ workspace, page }) => {
  const creating = await holdLater(workspace, "POST", API.create);
  await workspace.open(exampleText);
  await expect(workspace.table("orders")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+o");
  await field(page, "新しいモデルの名前").fill("made");
  creating.start("request");
  const tab = page.context().waitForEvent("page");
  await button(page, "ここに作る").click();
  await creating.caught();
  const opened = await tab;
  await page.bringToFront();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog");
  await page.keyboard.type("customers");
  await creating.release();
  // 作ったモデルは、別のタブで開く
  await opened.waitForURL(/model=/);
  await workspace.settled();
  expect(await search.count()).toBe(1);
  await expect(search.getByRole("combobox")).toHaveValue("customers");
});

/** やり直せる編集があるので反映していない、という知らせ */
const UNDONE = "反映すると「やり直す」が使えなくなるので、図には反映していません";

test("衝突の画面の「並べて見る」が開いている間は、Ctrl+Z もやり直しも図に効かず、閉じれば効く", async ({
  workspace,
  page,
}) => {
  const model = parseModel(exampleText);
  const text = serializeModel({
    ...model,
    views: [{ name: "v", sql: ["SELECT 1 AS a"], columns: [] }],
    layout: { ...model.layout, v: { x: 80, y: 400 } },
  });
  await workspace.open(text);
  await page.getByRole("navigation").getByRole("button", { name: "v", exact: true }).click();
  const sql = field(page, "SELECT 文");
  await sql.fill("SELECT 2 AS mine");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await writeFile(workspace.path, text.replace("SELECT 1 AS a", "SELECT 3 AS theirs"));
  await button(bar(page), "違いを見る…").click(PATIENT);
  await conflict(page).getByRole("option").first().click();
  await button(conflict(page), "並べて見る").click();
  const inside = page.getByRole("dialog", { name: "v の SELECT 文" });
  await expect(inside).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await workspace.settled();
  await expect(sql).toHaveValue("SELECT 2 AS mine");
  for (const key of ["ControlOrMeta+Shift+z", "ControlOrMeta+y", "Delete"]) await page.keyboard.press(key);
  await inside.getByRole("textbox").first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await workspace.settled();
  await expect(inside).toBeVisible();
  await expect(sql).toHaveValue("SELECT 2 AS mine");
  await button(inside, "閉じる").click();
  await expect(inside).toHaveCount(0);
  await expect(conflict(page)).toBeVisible();
  // Esc は、内側の画面だけを閉じる
  await button(conflict(page), "並べて見る").click();
  await expect(inside).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inside).toHaveCount(0);
  await expect(conflict(page)).toBeVisible();
  // 衝突の画面そのものでは、今までどおり効く。一覧は新しい内容と比べ直す
  await page.keyboard.press("ControlOrMeta+z");
  await expect(sql).toHaveValue("SELECT 1 AS a");
});

test.describe("元に戻している途中に、ほかの変更が届いたとき", () => {
  /** 2 つ編集し、ほかの変更を待たせて、times 回だけ元に戻す。その間、画面は版をたずねない */
  async function undoWhileWaiting(workspace: Workspace, times: number): Promise<void> {
    const { page } = workspace;
    const asking = await holdLater(workspace, "GET", API.revision);
    await workspace.open(exampleText);
    await editOrders(workspace);
    await field(page, "テーブルのコメント").fill("受注の説明");
    await field(page, "テーブルのコメント").blur();
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText("保存していない編集があるので", PATIENT);
    asking.start("request");
    await asking.caught(PATIENT);
    for (let i = 0; i < times; i++) await undo(page).click();
    await expect(status(page)).toHaveText(times === 2 ? "保存済み" : "未保存の変更あり");
    const answer = page.waitForResponse(API.revision);
    await asking.release();
    // 版をたずねる要求は settled が待たないので、届いたあとで、もう一度描き終えるのを待つ
    await (await answer).finished();
    await workspace.settled();
  }
  /** 元に戻した編集を、すべてやり直せる。ほかの変更は、ファイルに残っている */
  async function canRedo(workspace: Workspace, times: number): Promise<void> {
    const { page } = workspace;
    for (let i = 0; i < times; i++) await redo(page).click();
    await expect(workspace.table("orders")).toContainText("受注");
    await expect(field(page, "テーブルのコメント")).toHaveValue("受注の説明");
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await expect(bar(page)).toContainText("図には反映していません");
    expect(await workspace.read()).toBe(THEIRS);
  }

  test("保存した内容まで戻しても、やり直せる間は反映せず、そのことを知らせる", async ({
    workspace,
    page,
  }) => {
    await undoWhileWaiting(workspace, 2);
    expect(await redo(page).isEnabled()).toBe(true);
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await expect(bar(page)).toContainText(UNDONE);
    await canRedo(workspace, 2);
  });

  test("保存した内容まで戻していなければ、反映せず、やり直せる", async ({ workspace, page }) => {
    await undoWhileWaiting(workspace, 1);
    expect(await redo(page).isEnabled()).toBe(true);
    await canRedo(workspace, 1);
  });
});

test.describe("やり直せる編集だけがあって、ほかで変更されたとき", () => {
  const accept = (page: Page) => button(bar(page), "図に反映する");
  const customers = (workspace: Workspace) => workspace.table("customers");
  /** 1 つ編集して、元に戻す。保存するものはなく、やり直せる */
  async function undoEdit(workspace: Workspace): Promise<void> {
    const { page } = workspace;
    await editOrders(workspace);
    await undo(page).click();
    await expect(status(page)).toHaveText("保存済み");
    await expect(redo(page)).toBeEnabled();
  }
  async function notReflected(workspace: Workspace): Promise<void> {
    await expect(customers(workspace)).toContainText("メールアドレス");
    await expect(redo(workspace.page)).toBeEnabled();
  }
  async function reflected(workspace: Workspace): Promise<void> {
    const { page } = workspace;
    await expect(customers(workspace)).toContainText("連絡先", PATIENT);
    await expect(bar(page)).toContainText("図に反映しました");
    await expect(redo(page)).toBeDisabled();
    await expect(status(page)).toHaveText("保存済み");
  }
  /** 使えない名前を打って、欄に残す。編集にはならないので、やり直しの先は残る */
  async function reject(page: Page): Promise<void> {
    await field(page, "id の物理名").fill("total");
    await page.keyboard.press("Tab");
    await expect(page.locator("[data-rejected]")).toHaveCount(1);
  }

  for (const [title, at] of [
    ["たずねる前に", "request"],
    ["変わる前の版を答えている途中に", "answer"],
  ] as const) {
    test(`知らせが出る前の、${title} Ctrl+S を押しても、どちらを残すかは尋ねず、すぐに知らせる`, async ({
      workspace,
      page,
    }) => {
      const asking = await holdLater(workspace, "GET", API.revision);
      await workspace.open(exampleText);
      await undoEdit(workspace);
      asking.start(at);
      await asking.caught(PATIENT);
      await writeFile(workspace.path, THEIRS);
      await page.keyboard.press("ControlOrMeta+s");
      await expect(bar(page)).toContainText(UNDONE);
      await workspace.settled();
      expect(await conflict(page).count()).toBe(0);
      expect(await notice(page).filter({ hasText: "保存" }).count()).toBe(0);
      const answer = page.waitForResponse(API.revision);
      await asking.release();
      await (await answer).finished();
      await workspace.settled();
      // 前の答えが届いても、知らせは消えない
      expect(await bar(page).count()).toBe(1);

      // 知らせが出ているときも同じ
      await page.keyboard.press("ControlOrMeta+s");
      await workspace.settled();
      expect(await conflict(page).count()).toBe(0);
      await expect(bar(page)).toContainText(UNDONE);
      await notReflected(workspace);
      expect(await workspace.read()).toBe(THEIRS);
      await redo(page).click();
      await expect(workspace.table("orders")).toContainText("受注");
    });
  }

  test("図の配置だけが未保存で残っていれば、Ctrl+S で、今までどおりどちらを残すかを尋ねる", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(customers(workspace)).toBeVisible();
    await workspace.drag("customers", 0, 40);
    await workspace.drag("customers", 0, 40);
    await undo(page).click();
    await expect(status(page)).toHaveText("未保存の変更あり");
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page)).toBeVisible();
    expect(await workspace.read()).toBe(THEIRS);

    // 反映を選べば、動かした位置は残る
    await page.keyboard.press("Escape");
    await accept(page).click();
    await expect(customers(workspace)).toContainText("連絡先", PATIENT);
    await expect(status(page)).toHaveText("未保存の変更あり");
  });

  test("保存を断られてから調べる間にやり直したら、どちらを残すかを尋ねる", async ({ workspace, page }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    const asking = await holdLater(workspace, "GET", API.revision);
    await workspace.open(exampleText);
    await undoEdit(workspace);
    asking.start("request");
    await asking.caught(PATIENT);
    await writeFile(workspace.path, THEIRS);
    reading.start("answer");
    await page.keyboard.press("ControlOrMeta+s");
    await reading.caught(PATIENT);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(workspace.table("orders")).toContainText("受注");
    await reading.release();
    await expect(conflict(page)).toBeVisible();
    await asking.release();
    expect(await workspace.read()).toBe(THEIRS);
  });

  test("ほかの変更がなければ、Ctrl+S で、今までどおり保存する", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(notice(page)).toContainText("保存しました");
    await expect(redo(page)).toBeEnabled();
  });

  const MYSQL = exampleText
    .replace('"formatVersion": 1', '"formatVersion": 2')
    .replace('"postgresql"', '"mysql"')
    .replace(/^ {2}"schema".*\n/m, "")
    .replaceAll("timestamptz", "datetime")
    .replace(', "default": "now()"', "")
    .replaceAll(', "identity": "always"', "");
  const others: [string, string | undefined][] = [
    ["DB の種類が変わった", MYSQL],
    ["読めなくなった", "{"],
    ["なくなった", undefined],
  ];
  for (const [title, content] of others) {
    test(`ファイルの${title}ときは、Ctrl+S で、今までどおりどちらを残すかを尋ねる`, async ({
      workspace,
      page,
    }) => {
      await workspace.open(exampleText);
      await undoEdit(workspace);
      if (content === undefined) await rm(workspace.path);
      else await writeFile(workspace.path, content);
      await page.keyboard.press("ControlOrMeta+s");
      await expect(conflict(page)).toBeVisible();
      await expect(notice(page).filter({ hasText: "保存しました" })).toHaveCount(0);
      if (content !== undefined) expect(await workspace.read()).toBe(content);
    });
  }

  for (const at of ["request", "answer"] as const) {
    test(`たずねている途中(${at})に「図に反映する」を押しても、押したことが分かり、答えが届いたら反映する`, async ({
      workspace,
      page,
    }) => {
      const asking = await holdLater(workspace, "GET", API.revision);
      await workspace.open(exampleText);
      await undoEdit(workspace);
      await writeFile(workspace.path, THEIRS);
      await expect(bar(page)).toContainText(UNDONE, PATIENT);
      await expect(accept(page)).toBeEnabled();
      asking.start(at);
      await asking.caught(PATIENT);
      await accept(page).click();
      await expect(accept(page)).toBeDisabled();
      await expect(accept(page)).toBeFocused();
      await notReflected(workspace);
      await asking.release();
      await reflected(workspace);
    });
  }

  test("断られた文字が残っているときに反映を選ぶと、待っていることを知らせ、なくなれば反映する", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await reject(page);
    await writeFile(workspace.path, THEIRS);
    await accept(page).click(PATIENT);
    await expect(bar(page)).toContainText("入力や操作が終わると、図に反映します");
    // 押したボタンは、押せない形で残る。フォーカスは失われない
    // 待つ間に画面が何度かたずねても、変わらない
    for (let i = 0; i < 6; i++) await page.waitForResponse(API.revision, PATIENT);
    await workspace.settled();
    await expect(accept(page)).toBeDisabled();
    await expect(accept(page)).toBeFocused();
    // 待っている間に保存しようとしても、断られた文字の欄に戻るだけで、選んだことは残る
    await page.keyboard.press("ControlOrMeta+s");
    await expect(notice(page)).toContainText("保存していません。カラム「total」は、すでにあります");
    await expect(bar(page)).toContainText("入力や操作が終わると、図に反映します");
    await notReflected(workspace);
    await expect(field(page, "id の物理名")).toBeFocused();
    await page.keyboard.press("Escape");
    await reflected(workspace);
  });

  test("打ちかけのまま反映を選ぶと、打った文字が編集になり、反映せずに、そのことを知らせる", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    await field(page, "テーブルの論理名").fill("打ちかけ");
    await accept(page).click();
    await expect(bar(page)).toContainText("保存していない編集があるので");
    await expect(workspace.table("orders")).toContainText("打ちかけ");
    await expect(customers(workspace)).toContainText("メールアドレス");
  });

  test("反映を選んでも、反映する前にやり直しの先が変わったら、また尋ねる", async ({ workspace, page }) => {
    const asking = await holdLater(workspace, "GET", API.revision);
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    asking.start("request");
    await asking.caught(PATIENT);
    await accept(page).click();
    await expect(accept(page)).toBeDisabled();
    // 選んだあとで、やり直して別の編集をし、それを戻す。やり直しの先は、選んだときとは違う編集になる
    await redo(page).click();
    await editOrders(workspace, "選んだあとの編集");
    await undo(page).click();
    await undo(page).click();
    await expect(status(page)).toHaveText("保存済み");
    await asking.release();
    await expect(accept(page)).toBeEnabled(PATIENT);
    await expect(bar(page)).toContainText(UNDONE);
    await notReflected(workspace);
    await redo(page).click();
    await redo(page).click();
    await expect(workspace.table("orders")).toContainText("選んだあとの編集");
    await undo(page).click();
    await undo(page).click();
    await accept(page).click();
    await reflected(workspace);
  });

  test("反映を選んでも、反映する前にファイルが元に戻ったら、次に変わったときに、また尋ねる", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await reject(page);
    await writeFile(workspace.path, THEIRS);
    await accept(page).click(PATIENT);
    await expect(bar(page)).toContainText("入力や操作が終わると、図に反映します");
    await writeFile(workspace.path, exampleText);
    await expect(bar(page)).toHaveCount(0, PATIENT);
    await field(page, "id の物理名").press("Escape");
    await writeFile(workspace.path, THEIRS_LATER);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    await expect(accept(page)).toBeEnabled();
    await notReflected(workspace);
  });

  test("反映しても「やり直す」が使えるままの変更は、知らせずに受け入れる", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    // 中身は同じで、書き方だけが違う
    await writeFile(workspace.path, `${exampleText}\n`);
    const read = page.waitForResponse(
      (r) => API.model.test(r.url()) && r.request().method() === "GET",
      PATIENT,
    );
    await (await read).finished();
    await page.waitForResponse(API.revision, PATIENT);
    await workspace.settled();
    expect(await bar(page).count()).toBe(0);
    await expect(redo(page)).toBeEnabled();
    // 版は合っているので、そのまま保存できる
    await redo(page).click();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(notice(page)).toContainText("保存しました");
    expect(await workspace.read()).toContain("受注");
  });

  test("反映を選んだとき、答えを得られなければ、理由を伝え、また選べるようにする", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    await workspace.closed();
    await accept(page).click();
    await expect(notice(page)).toContainText("kasasagi につながりません");
    await expect(accept(page)).toBeEnabled();
    await notReflected(workspace);
    // 起動し直すと、前の token は使えない
    const url = await workspace.restart();
    await accept(page).press("Enter");
    await expect(notice(page)).toContainText("起動し直");
    await expect(accept(page)).toBeEnabled();
    await notReflected(workspace);
    await expect(notice(page)).toContainText("もう一度「図に反映する」を押してください");
    // 新しい URL で開いたタブがあれば、選ぶだけで反映する
    const fresh = await page.context().newPage();
    await fresh.goto(url);
    await expect(fresh.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
    await page.bringToFront();
    await accept(page).press("Enter");
    await reflected(workspace);
    await expect(notice(page)).toHaveCount(0);
  });

  test("反映を選んだあとにやり直したら、答えを得られなかったことは、あとから知らせない", async ({
    workspace,
    page,
  }) => {
    const reading = await interceptLater(page, "GET", API.model);
    const asking = await holdLater(workspace, "GET", API.revision);
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    asking.start("request");
    await asking.caught(PATIENT);
    const freed = Promise.withResolvers<void>();
    reading.start(async (route) => {
      reading.stop();
      await freed.promise;
      await route.fulfill({ status: 400, json: { error: "読めない場所です" } });
    });
    await accept(page).click();
    await reading.caught(PATIENT);
    await redo(page).click();
    const answer = page.waitForResponse(API.model);
    freed.resolve();
    await (await answer).finished();
    await workspace.settled();
    expect(await notice(page).filter({ hasText: "ファイルを開けませんでした" }).count()).toBe(0);
    await expect(workspace.table("orders")).toContainText("受注");
    await asking.release();
  });

  test("まだ保存していない新しいファイルなら、ほかで作られていたとき、Ctrl+S で、今までどおり尋ねる", async ({
    workspace,
    page,
  }) => {
    await workspace.open();
    await button(page, "テーブルを追加").click();
    await undo(page).click();
    await expect(status(page)).toHaveText("新規(未保存)");
    await writeFile(workspace.path, THEIRS);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page)).toBeVisible();
    expect(await workspace.read()).toBe(THEIRS);
  });

  /** 図の変わらない、書き方だけの変更 */
  const REWRITTEN = `${exampleText}\n`;

  test("図の変わらない変更のすぐあとに Ctrl+S を押すと、尋ねずに、新しい版に合わせて保存する", async ({
    workspace,
    page,
  }) => {
    const asking = await holdLater(workspace, "GET", API.revision);
    await workspace.open(exampleText);
    await undoEdit(workspace);
    asking.start("request");
    await asking.caught(PATIENT);
    await writeFile(workspace.path, REWRITTEN);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(notice(page)).toContainText("保存しました");
    expect(await conflict(page).count()).toBe(0);
    expect(await workspace.read()).toBe(exampleText);
    await asking.release();
    // やり直せるまま残り、そのまま保存もできる
    await redo(page).click();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toContain("受注");
  });

  for (const [title, at] of [
    ["ファイルを読んだあとに", "read"],
    ["2 回目の保存が届く前に", "save"],
  ] as const) {
    test(`図の変わらない変更に合わせて保存し直す途中、${title}図の変更が届いたら、上書きしない`, async ({
      workspace,
      page,
    }) => {
      const asking = await holdLater(workspace, "GET", API.revision);
      const reading = await holdLater(workspace, "GET", API.model);
      const saving = await holdLater(workspace, "PUT", API.model);
      await workspace.open(exampleText);
      await undoEdit(workspace);
      asking.start("request");
      await asking.caught(PATIENT);
      await writeFile(workspace.path, REWRITTEN);
      reading.start("answer");
      await page.keyboard.press("ControlOrMeta+s");
      await reading.caught(PATIENT);
      if (at === "read") await writeFile(workspace.path, THEIRS);
      else saving.start("request");
      await reading.release();
      if (at === "save") {
        await saving.caught(PATIENT);
        await writeFile(workspace.path, THEIRS);
        await saving.release();
      }
      await expect(bar(page)).toContainText(UNDONE);
      await workspace.settled();
      expect(await workspace.read()).toBe(THEIRS);
      expect(await notice(page).filter({ hasText: "保存しました" }).count()).toBe(0);
      await notReflected(workspace);
      await asking.release();
    });
  }

  for (const [title, edit, asks] of [
    ["図の配置だけを変えていれば、動かした位置を保存する", "layout", false],
    ["設計を編集していれば、今までどおり尋ねる", "design", true],
  ] as const) {
    test(`図の変わらない変更のすぐあとの Ctrl+S は、${title}`, async ({ workspace, page }) => {
      const asking = await holdLater(workspace, "GET", API.revision);
      await workspace.open(exampleText);
      await expect(customers(workspace)).toBeVisible();
      if (edit === "layout") await workspace.drag("customers", 0, 40);
      else await editOrders(workspace);
      await expect(status(page)).toHaveText("未保存の変更あり");
      asking.start("request");
      await asking.caught(PATIENT);
      await writeFile(workspace.path, REWRITTEN);
      await page.keyboard.press("ControlOrMeta+s");
      if (asks) {
        await expect(conflict(page)).toBeVisible();
        expect(await workspace.read()).toBe(REWRITTEN);
      } else {
        await expect(notice(page)).toContainText("保存しました");
        expect(await conflict(page).count()).toBe(0);
        const before = parseModel(exampleText).layout.customers;
        const after = parseModel(await workspace.read()).layout.customers;
        expect(after?.y).toBeGreaterThan(before?.y as number);
      }
      await asking.release();
    });
  }

  test("保存し直すのは 1 回だけで、書き方がまた変わっていたら、今までどおり尋ねる", async ({
    workspace,
    page,
  }) => {
    const asking = await holdLater(workspace, "GET", API.revision);
    const reading = await holdLater(workspace, "GET", API.model);
    await workspace.open(exampleText);
    await undoEdit(workspace);
    asking.start("request");
    await asking.caught(PATIENT);
    await writeFile(workspace.path, REWRITTEN);
    reading.start("answer");
    await page.keyboard.press("ControlOrMeta+s");
    await reading.caught(PATIENT);
    await writeFile(workspace.path, `${REWRITTEN}\n`);
    await reading.release();
    await expect(conflict(page)).toBeVisible();
    expect(await workspace.read()).toBe(`${REWRITTEN}\n`);
    await asking.release();
  });

  test("保存し直す途中にやり直したら、その編集を保存せずに、尋ねる", async ({ workspace, page }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    const asking = await holdLater(workspace, "GET", API.revision);
    await workspace.open(exampleText);
    await undoEdit(workspace);
    asking.start("request");
    await asking.caught(PATIENT);
    await writeFile(workspace.path, REWRITTEN);
    reading.start("answer");
    await page.keyboard.press("ControlOrMeta+s");
    await reading.caught(PATIENT);
    await redo(page).click();
    await reading.release();
    await expect(conflict(page)).toBeVisible();
    expect(await workspace.read()).toBe(REWRITTEN);
    await asking.release();
  });

  test("反映を選んで待つ間に kasasagi が止まったら、理由を伝え、また選べるようにする", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await reject(page);
    await writeFile(workspace.path, THEIRS);
    await accept(page).click(PATIENT);
    await expect(bar(page)).toContainText("入力や操作が終わると、図に反映します");
    await workspace.closed();
    await expect(notice(page)).toContainText("kasasagi につながりません", PATIENT);
    await expect(bar(page)).toContainText(UNDONE);
    await expect(accept(page)).toBeEnabled();
    await notReflected(workspace);
    // 選ばなければ、止まったままでも、繰り返し知らせない
    await button(notice(page), "閉じる").click();
    await page.waitForTimeout(3000);
    await expect(notice(page)).toHaveCount(0);
  });

  test("止まったあとで、やり直してから反映を選んでも、理由を伝える", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await undoEdit(workspace);
    await writeFile(workspace.path, THEIRS);
    await expect(bar(page)).toContainText(UNDONE, PATIENT);
    await workspace.closed();
    await redo(page).click();
    await accept(page).click();
    await expect(notice(page)).toContainText("kasasagi につながりません", PATIENT);
    await expect(workspace.table("orders")).toContainText("受注");
  });
});
