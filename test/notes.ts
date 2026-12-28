// 取り込みの知らせを、利用者が読む文にして比べるための形。

import type { Note } from "../src/core/compare/diff.ts";
import { noteText } from "../src/core/compare/report.ts";
import type { Skipped } from "../src/core/dialects/dialect.ts";
import { detailText, NOTE_NAMES, targetText } from "../src/core/dialects/note-text.ts";

export const written = (skipped: readonly Skipped[]) =>
  skipped.map((s) => ({ kind: NOTE_NAMES[s.code], name: targetText(s), detail: detailText(s.detail) }));

export const writtenNotes = (notes: readonly Note[]) =>
  notes.map((n) => ({ id: n.id, code: n.code, ...noteText(n), review: n.review }));
