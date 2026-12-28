// 取り込みの知らせを、利用者が読む文にして比べるための形。

import type { Note } from "../src/core/compare/diff.ts";
import { noteText as textOf } from "../src/core/compare/report.ts";
import type { Skipped } from "../src/core/dialects/dialect.ts";
import { detailText, NOTE_NAMES, targetText } from "../src/core/dialects/note-text.ts";
import { say } from "./texts.ts";

export const written = (skipped: readonly Skipped[]) =>
  skipped.map((s) => ({
    kind: say(NOTE_NAMES[s.code]),
    name: say(targetText(s)),
    detail: say(detailText(s.detail)),
  }));

export const noteText = (n: Note) => {
  const { kind, name, detail } = textOf(n);
  return { kind: say(kind), name: say(name), detail: say(detail) };
};

export const writtenNotes = (notes: readonly Note[]) =>
  notes.map((n) => ({ id: n.id, code: n.code, ...noteText(n), review: n.review }));
