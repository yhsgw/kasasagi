// 誤りと注意を、プログラムで読む形にする。check、compare、alter、format、show、import の JSON に出すほか、別の入口からも使える。
import type { Language } from "../i18n/languages.ts";
import { type Message, message, type Text, translator } from "../i18n/message.ts";
import type { ModelFileError } from "./file.ts";
import { type FoundIssue, type IssueSeverity, writeIssue } from "./issue.ts";
import { type IssueCode, issueCode, usualField } from "./issue-codes.ts";
import type { TextPosition } from "./json-position.ts";
import { type Model, relationKey } from "./model.ts";
import { type At, existing, namesAt, type Path, pointerOf } from "./place.ts";

export interface ReportedIssue extends Partial<TextPosition> {
  severity: IssueSeverity;
  table?: string;
  code: IssueCode;
  /** 場所の名前。名前のない場所と、ファイル全体の誤りでは省く */
  at?: At;
  /** ファイルの中の場所(JSON Pointer)。書かれていない項目なら、それを書くはずのところ */
  pointer?: string;
  /** そこで使える項目の名前。unknownProperty だけに付く */
  allowed?: string[];
  message: string;
}

/** 読めないモデルのファイルの結果 */
export interface InvalidFile {
  outputVersion: 1;
  result: "invalid";
  file: string;
  issues: ReportedIssue[];
}

function placeIn(raw: unknown, path: Path): Pick<ReportedIssue, "at" | "pointer"> {
  const at = namesAt(raw, path);
  return { ...(Object.keys(at).length > 0 ? { at } : {}), pointer: pointerOf(existing(raw, path)) };
}

/** 設計の誤りの、ファイルの中の場所。検査が場所を出していなければ、カラムと文の種類で決める */
function pathOf(model: Model, { table, relation, path, text, spot }: FoundIssue): Path {
  const field = usualField(text);
  const usual = field === undefined ? [] : [field];
  if (relation !== undefined) {
    return ["relations", model.relations.findIndex((r) => relationKey(r) === relation), ...(spot ?? usual)];
  }
  if (table === undefined) return spot ?? usual;
  const at = model.tables.findIndex((t) => t.name === table);
  const [kind, i] = at >= 0 ? ["tables", at] : ["views", model.views.findIndex((v) => v.name === table)];
  if (spot) return [kind, i, ...spot] as Path;
  // path は、テーブルの名前から始まる
  const columns = (kind === "tables" ? model.tables[at] : model.views[i as number])?.columns ?? [];
  const column = path[1] === undefined ? -1 : columns.findIndex((c) => c.name === path[1]);
  return [kind, i, ...(column < 0 ? [] : ["columns", column]), ...usual] as Path;
}

/** 設計の誤りと注意。raw は、書かれているとおりのファイルの内容 */
export function reportDesign(
  model: Model,
  raw: unknown,
  issues: readonly FoundIssue[],
  language: Language,
): ReportedIssue[] {
  return issues.map((issue) => {
    const { severity, table, message } = writeIssue(issue, language);
    return {
      severity,
      ...(table === undefined ? {} : { table }),
      code: issueCode(issue.text, severity),
      ...placeIn(raw, pathOf(model, issue)),
      message,
    };
  });
}

/** 読めない理由の文。JSON として読めないファイルの中身は、入れない */
export const reasonOf = ({ text, position }: ModelFileError): Text =>
  position && typeof text === "object" && "key" in text && text.key === "file.notJson"
    ? message("file.notJsonAt", { ...position })
    : text;

/** 読めないファイルの理由 */
export function reportInvalid(error: ModelFileError, file: string, language: Language): InvalidFile {
  const { say } = translator(language);
  const { issues, raw, position } = error;
  const reason = reasonOf(error) as Message;
  const field = usualField(reason);
  const whole = {
    ...{ severity: "error" as const, code: issueCode(reason), ...position },
    ...(field === undefined ? {} : placeIn(raw, [field])),
    message: say(reason),
  };
  const found = issues.map((i) => ({
    ...{ severity: "error" as const, code: i.code, ...(i.place && placeIn(raw, i.place)), ...i.position },
    ...(i.allowed && { allowed: i.allowed }),
    message: say(message("common.at", { place: i.path, text: i.message })),
  }));
  return { outputVersion: 1, result: "invalid", file, issues: found.length > 0 ? found : [whole] };
}
