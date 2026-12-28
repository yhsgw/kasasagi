import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseSync } from "vite";
import { expect, test } from "vitest";
import { renderSvg } from "../../src/core/svg.ts";
import { type Language, TEXTS } from "../../src/i18n/languages.ts";
import { type Key, message, pieces, sentences, translator } from "../../src/i18n/message.ts";
import { KeysDialog } from "../../src/web/panels/KeysDialog.tsx";
import { KeysEditor } from "../../src/web/panels/KeysEditor.tsx";
import { ReadColumnsDialog } from "../../src/web/panels/ReadColumnsDialog.tsx";
import { RelationEditor } from "../../src/web/panels/RelationEditor.tsx";
import { LanguageContext, Rich } from "../../src/web/text.tsx";
import { generateModel, withViews } from "../generate.ts";
import { JAPANESE, sourceLiterals } from "../japanese.ts";

const LANGUAGES = Object.keys(TEXTS) as Language[];
const KEYS = Object.keys(TEXTS.ja) as Key[];
/** 言語ごとの、鍵と文の組。数で変わる文は、1 つずつに分ける */
const written = LANGUAGES.flatMap((language) =>
  Object.entries(TEXTS[language]).flatMap(([key, entry]) =>
    (typeof entry === "string" ? [entry] : Object.values(entry)).map((text) => ({ language, key, text })),
  ),
);
const sourceOf = (file: string) => readFileSync(`src/${file}`, "utf8");
const placesIn = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
const literals = sourceLiterals();

/** 改行を書いてよい文。1 件ずつ行を分ける、図にできないものの説明と、コマンドの使い方 */
const MULTILINE: readonly string[] = ["common.lines", "cli.usage", "start.usage", "start.usageCommands"];
/** 見出しだけで分かる言語では、空にしておく補足 */
const OPTIONAL: readonly string[] = ["ja term.identityHint"];

test("日本語と英語の訳は、鍵がそろっている", () => {
  expect(Object.keys(TEXTS.en)).toEqual(KEYS);
});

test("値の場所の名前は、どの言語でも日本語の文と同じ", () => {
  const wrong = written.filter(({ key, text }) => {
    const [mine, base] = [placesIn(text), placesIn(TEXTS.ja[key as Key])];
    // 1 件のときの文は、数を書かなくてもよい
    return mine.some((n) => !base.includes(n)) || base.some((n) => n !== "count" && !mine.includes(n));
  });
  expect(wrong).toEqual([]);
  // 数で変わらない文と、2 件以上の文では、数も落とさない
  const lost = KEYS.filter((key) => {
    const entry = TEXTS.en[key];
    const other = typeof entry === "string" ? entry : entry.other;
    return placesIn(TEXTS.ja[key]).includes("count") && !placesIn(other).includes("count");
  });
  expect(lost).toEqual([]);
});

test("数で変わる文は、数を count で受け取り、その言語に要る形がそろっている", () => {
  for (const language of LANGUAGES) {
    const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
    for (const [key, entry] of Object.entries(TEXTS[language])) {
      if (typeof entry === "string") continue;
      expect(placesIn(TEXTS.ja[key as Key]), key).toContain("count");
      expect(Object.keys(entry).sort(), key).toEqual([...forms].sort());
    }
  }
});

test("訳に、制御文字、値の場所でない波かっこ、端末や CI への命令を書けない", () => {
  const wrong = written.filter(({ language, key, text }) => {
    const lines = MULTILINE.includes(key) ? text.replaceAll("\n", " ") : text;
    return (
      (text === "") !== OPTIONAL.includes(`${language} ${key}`) ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(lines) ||
      /[{}]/.test(text.replace(/\{\w+\}/g, "")) ||
      /^\s*(::|##\[)/m.test(text)
    );
  });
  expect(wrong).toEqual([]);
});

test("訳のファイルには、文字と、数で変わる文の組だけを書く", () => {
  for (const language of LANGUAGES) {
    const { program } = parseSync(`${language}.ts`, sourceOf(`i18n/${language}.ts`));
    const [node] = program.body.filter((n) => n.type !== "ImportDeclaration");
    // 書ける形は 1 つだけ: export const ja = { "鍵": 文字、または { one: 文字, other: 文字 } }
    const read = (raw: unknown, depth: number): boolean => {
      const n = raw as { type: string; value?: unknown; expression?: unknown; expressions?: unknown[] };
      if (n.type === "TSSatisfiesExpression" || n.type === "TSAsExpression") return read(n.expression, depth);
      if (n.type === "Literal") return typeof n.value === "string";
      if (n.type === "TemplateLiteral") return n.expressions?.length === 0;
      if (n.type !== "ObjectExpression" || depth > 1) return false;
      const { properties } = raw as { properties: { type: string; computed: boolean; value: unknown }[] };
      return properties.every((p) => p.type === "Property" && !p.computed && read(p.value, depth + 1));
    };
    expect(program.body.filter((n) => n.type !== "ImportDeclaration")).toHaveLength(1);
    const { declaration } = node as unknown as { declaration: { declarations: { init: unknown }[] } };
    expect(declaration.declarations).toHaveLength(1);
    expect(read(declaration.declarations[0]?.init, 0)).toBe(true);
  }
});

test("英語の訳に、日本語が残っていない", () => {
  expect(written.filter(({ language, text }) => language === "en" && JAPANESE.test(text))).toEqual([]);
});

test("英語の訳は、モデリングと SQL の用語を使い、別の言い方を混ぜない", () => {
  const OTHERS = /display[- ]?names?|type[- ]?alias|auto[- ]?number|check on update/i;
  expect(written.filter(({ language, text }) => language === "en" && OTHERS.test(text))).toEqual([]);
  // 鍵の名前もそろえる
  expect(KEYS.filter((key) => OTHERS.test(key))).toEqual([]);
  // 見出しの名前を引く文は、見出しと同じ書き方にする
  expect(TEXTS.en["relationship.parents"]).toContain(`“${TEXTS.en["term.notNull"]}”`);
});

test("使っていない鍵がない", () => {
  const texts = new Set(literals.map((l) => l.text));
  // 種類の名前などから鍵を作るところ。例: `term.${kind}`
  const patterns = [...texts]
    .filter((t) => /^\w+\.[\w.]*\0/.test(t))
    .map((t) => new RegExp(`^${t.replaceAll(".", "\\.").replaceAll("\0", "\\w+")}$`));
  expect(KEYS.filter((key) => !texts.has(key) && !patterns.some((p) => p.test(key)))).toEqual([]);
});

test("コードに残る日本語は、決めた数から増えない", () => {
  const counts: Record<string, number> = {};
  for (const { file, text } of literals) if (JAPANESE.test(text)) counts[file] = (counts[file] ?? 0) + 1;
  // 増えたら、新しい文を src/i18n/ja.ts と en.ts に移す。減ったら、ファイルの数も減らす
  expect(counts).toEqual(JSON.parse(readFileSync("test/frozen/japanese-in-code.json", "utf8")));
});

test("画面で、文字を HTML として扱うところがない", () => {
  const HTML = /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|srcdoc/i;
  expect([...new Set(literals.map((l) => l.file))].filter((f) => HTML.test(sourceOf(f)))).toEqual([]);
});

test("値の中の {名前} は、置き換えない", () => {
  const t = translator("ja");
  expect(t("common.goTo", { name: "{name}" })).toBe("{name} へ移る");
  expect(t("apply.effect", { title: "{count}", count: 3 })).toBe("{count} 3 件");
  expect(pieces("ja", "common.goTo")).toEqual(["", "name", " へ移る"]);
});

test("数、並び、入れ子の文を、言語に合わせて書く", () => {
  const size = (tables: number, views: number) => [
    message("common.tables", { count: tables }),
    message("common.views", { count: views }),
  ];
  const text = message("import.replaces", { size: size(1, 12345) });
  expect(translator("ja").say(text)).toBe(
    "今の図(1 テーブル、12345 ビュー)を置き換えます。「元に戻す」で戻せます。",
  );
  expect(translator("en").say(text)).toBe(
    "This replaces the current diagram (1 table and 12345 views). You can go back with “Undo”.",
  );
  const both = sentences(message("file.saved"), "理由", message("file.gone", { file: "a" }));
  expect(translator("ja").say(both)).toBe("保存しました。理由。ファイルがなくなっています: a");
  expect(translator("en").list(["A", "B", "C"])).toBe("A, B, and C");
  expect(translator("ja").list(["A", "B", "C"])).toBe("A、B、C");
});

/** 画面の部品を、その言語で描く */
const draw = (language: Language, node: ReactNode) =>
  renderToStaticMarkup(createElement(LanguageContext, { value: language }, node));

test("文の途中に部品を入れても、値は文字のまま出る", () => {
  const node = createElement(Rich<"compare.sameTable">, {
    text: "compare.sameTable",
    mine: createElement("code", null, "<b>{theirs}"),
    theirs: "b",
  });
  expect(draw("ja", node)).toBe("<code>&lt;b&gt;{theirs}</code> と b は、同じテーブルかもしれません");
  expect(draw("en", node)).toBe("<code>&lt;b&gt;{theirs}</code> and b may be the same table");
});

test("英語で描いた画面と図に、日本語が残らない", () => {
  const model = withViews(generateModel(3), 2);
  const english = {
    ...model,
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({ ...c, logicalName: undefined })),
    })),
  };
  const [table, relation] = [english.tables[1], english.relations[0]];
  if (!table || !relation) throw new Error("例のモデルが小さすぎる");
  const editing = { apply: () => true, attempt: () => undefined, remove: () => {} };
  const nothing = () => {};
  const nodes = [
    createElement(KeysDialog, { onClose: nothing }),
    createElement(KeysEditor, { ...editing, table }),
    createElement(RelationEditor, {
      ...editing,
      model: english,
      relation,
      onChanged: nothing,
      onGo: nothing,
    }),
    createElement(ReadColumnsDialog, {
      plan: { columns: [{ column: { name: "" }, known: false }], removed: ["a", "b"] },
      onAccept: nothing,
      onClose: nothing,
    }),
  ];
  for (const node of nodes) {
    expect(draw("ja", node)).toMatch(JAPANESE);
    expect(draw("en", node)).not.toMatch(JAPANESE);
  }
  const view = { mode: "physical", detail: "names" } as const;
  expect(renderSvg(english, { ...view, language: "ja" }).svg).toContain(">ビュー<");
  expect(renderSvg(english, { ...view, language: "en" }).svg).toContain(">View<");
});
