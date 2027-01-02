// 作ったモデルの知らせ方。結果の値と、それを文字にする部分を分ける。
// 図にできなかったものの一覧は、compare と同じ形(種類、名前、説明、id)にする。
import { type Code, message, type Text, type Translator } from "../i18n/message.ts";
import { type Note, notesFrom } from "./compare/diff.ts";
import type { Other, Target } from "./compare/evaluate.ts";
import { describeNote, describeTarget, hasTold, type NoteJson, noteJson } from "./compare/report.ts";
import { safeLine } from "./compare/safe-text.ts";
import { dialectOf } from "./dialects/index.ts";

export interface ImportReport {
  outputVersion: 1;
  /** review は、作ったが、人が確かめるものがある */
  result: "created" | "review";
  file: string;
  source: Target;
  imported: Record<"domains" | "tables" | "views" | "relations", number>;
  notImported: NoteJson[];
  /** 版の注意など、確認を求めない知らせ */
  information: NoteJson[];
  /** 図にできなかったものを残したファイル */
  notImportedFile?: string;
}

/** 図にできなかったものと、知らせるだけのもの */
function notesOf({ skipped }: Pick<Other, "skipped">): Record<"review" | "information", Note[]> {
  const notes = notesFrom(skipped);
  return { review: notes.filter((n) => n.review), information: notes.filter((n) => !n.review) };
}

export function reportImport(
  found: Other,
  file: string,
  t: Translator,
  notImportedFile?: string,
): ImportReport {
  const { model, partial, theirs } = found;
  const notes = notesOf(found);
  return {
    outputVersion: 1,
    result: notes.review.length > 0 || partial ? "review" : "created",
    file,
    source: { ...theirs, ...(partial ? { partial } : {}) },
    imported: {
      domains: model.domains.length,
      tables: model.tables.length,
      views: model.views.length,
      relations: model.relations.length,
    },
    notImported: notes.review.map((n) => noteJson(n, t)),
    information: notes.information.map((n) => noteJson(n, t)),
    ...(notImportedFile === undefined ? {} : { notImportedFile }),
  };
}

const noteLine = (n: Note, t: Translator): string => {
  const { place, what, body } = describeNote(n, { changed: new Set() });
  const [name, detail]: [Code, Text | Code] = [{ code: place }, body];
  return t("report.note", { what, place: name, body: detail });
};
/** 図にできなかったものの一覧 */
const skippedLines = (notes: readonly Note[], t: Translator): string[] =>
  notes.length === 0
    ? []
    : [
        "",
        t("import.skippedCount", { count: notes.length }),
        ...notes.map((n) => `  - ${noteLine(n, t)}  id=${n.id}`),
      ];

/** 作らなかったときに、理由に添えるもの */
export const missingLines = (found: Pick<Other, "skipped">, t: Translator): string[] =>
  skippedLines(notesOf(found).review, t);

export function writeImport(found: Other, file: string, t: Translator, notImportedFile?: string): string {
  const { model, partial, theirs } = found;
  const { review, information } = notesOf(found);
  const counts = [
    message("import.tables", { count: model.tables.length }),
    ...(model.views.length > 0 ? [message("import.views", { count: model.views.length })] : []),
    message("import.relationships", { count: model.relations.length }),
  ];
  const mysql = theirs.database === "mysql" || theirs.database === "mariadb";
  const notices: string[] = [
    ...information.map((n) => noteLine(n, t)),
    ...(model.views.length > 0 && dialectOf(model).views.rewrites ? [t("import.rewritten")] : []),
    ...(mysql ? [t("scope.mysql")] : []),
  ];
  const lines = [
    t("cli.imported", { file: { code: file }, source: describeTarget(theirs), counts }),
    ...(partial ? ["", t("partial.unsure"), t("cli.importHidden"), t("partial.roles")] : []),
    ...skippedLines(review, t),
    ...(review.length > 0 || hasTold(information) ? [] : ["", t("report.noneFound")]),
    ...(notices.length > 0 ? ["", t("report.notices"), ...notices.map((n) => `  - ${n}`)] : []),
    ...(notImportedFile === undefined
      ? []
      : ["", t("cli.importRecorded", { file: { code: notImportedFile } })]),
  ];
  return `${lines.map(safeLine).join("\n")}\n`;
}
