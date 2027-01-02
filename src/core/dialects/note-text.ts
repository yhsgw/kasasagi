// 取り込みの一覧に出す種類と説明の、人が読む文。
// 文を直しても、確認済みの記録の指紋は変わらない(compare/fingerprint-text.ts)。
import { type Message, message, type Text, TextError } from "../../i18n/message.ts";
import { isRecord, readText, unknownText } from "../../i18n/received.ts";
import { NAME_PROBLEMS } from "../model.ts";
import type { Skipped } from "./dialect.ts";
import { type Detail, type DetailTexts, detailWriter, type NoteCode } from "./notes.ts";

export const NOTE_NAMES: Record<NoteCode, Message> = {
  check: message("noteKind.check"),
  databaseVersion: message("noteKind.databaseVersion"),
  domain: message("noteKind.domain"),
  wal: message("noteKind.wal"),
  other: message("noteKind.other"),
  event: message("noteKind.event"),
  index: message("noteKind.index"),
  indexOption: message("noteKind.indexOption"),
  columnOption: message("noteKind.columnOption"),
  viewColumns: message("noteKind.viewColumns"),
  sequence: message("noteKind.sequence"),
  snapshot: message("noteKind.snapshot"),
  table: message("noteKind.table"),
  notTable: message("noteKind.notTable"),
  tableOption: message("noteKind.tableOption"),
  default: message("noteKind.default"),
  viewDatabaseName: message("noteKind.viewDatabaseName"),
  trigger: message("noteKind.trigger"),
  partition: message("noteKind.partition"),
  partitioning: message("noteKind.partitioning"),
  view: message("noteKind.view"),
  definer: message("noteKind.definer"),
  viewOption: message("noteKind.viewOption"),
  viewError: message("noteKind.viewError"),
  materializedView: message("noteKind.materializedView"),
  materializedViewOption: message("noteKind.materializedViewOption"),
  rule: message("noteKind.rule"),
  temporaryView: message("noteKind.temporaryView"),
  primaryKey: message("noteKind.primaryKey"),
  primaryKeyOption: message("noteKind.primaryKeyOption"),
  virtualTable: message("noteKind.virtualTable"),
  nestedDefault: message("noteKind.nestedDefault"),
  nestedDescription: message("noteKind.nestedDescription"),
  otherDataset: message("noteKind.otherDataset"),
  constraint: message("noteKind.constraint"),
  constraintOption: message("noteKind.constraintOption"),
  constraintTrigger: message("noteKind.constraintTrigger"),
  legacyView: message("noteKind.legacyView"),
  foreignKey: message("noteKind.foreignKey"),
  foreignKeyAction: message("noteKind.foreignKeyAction"),
  externalTable: message("noteKind.externalTable"),
  viewDefinition: message("noteKind.viewDefinition"),
  statement: message("noteKind.statement"),
  statistics: message("noteKind.statistics"),
  exclusion: message("noteKind.exclusion"),
  identityOption: message("noteKind.identityOption"),
  period: message("noteKind.period"),
  collation: message("noteKind.collation"),
  type: message("noteKind.type"),
  generated: message("noteKind.generated"),
  inheritance: message("noteKind.inheritance"),
  policy: message("noteKind.policy"),
  routine: message("noteKind.routine"),
  indexCollation: message("noteKind.indexCollation"),
  notNullOption: message("noteKind.notNullOption"),
  rowSecurityOption: message("noteKind.rowSecurityOption"),
  triggerOption: message("noteKind.triggerOption"),
  replicaIdentity: message("noteKind.replicaIdentity"),
  tableCollation: message("noteKind.tableCollation"),
  databaseCollation: message("noteKind.databaseCollation"),
  srid: message("noteKind.srid"),
  privileges: message("noteKind.privileges"),
  defaultPrivileges: message("noteKind.defaultPrivileges"),
  extension: message("noteKind.extension"),
  collationDefinition: message("noteKind.collationDefinition"),
  textSearch: message("noteKind.textSearch"),
  operator: message("noteKind.operator"),
  cast: message("noteKind.cast"),
  eventTrigger: message("noteKind.eventTrigger"),
  publication: message("noteKind.publication"),
  notChecked: message("noteKind.notChecked"),
};

const withDefinition = (reason: Message, definition: string | undefined): Message =>
  definition === undefined ? reason : message("skipped.definition", { reason, definition });

const TEXTS: DetailTexts<Message> = {
  badName: ({ problem }) =>
    problem ? message("skipped.badNameWhy", { problem: NAME_PROBLEMS[problem] }) : message("skipped.badName"),
  badType: ({ column }) => message("skipped.badType", { column }),
  parentMissing: ({ parent }) => message("skipped.parentMissing", { parent }),
  parentColumnMissing: ({ parent }) => message("skipped.parentColumnMissing", { parent }),
  hiddenColumn: () => message("skipped.hiddenColumn"),
  unreadableActions: () => message("skipped.unreadableActions"),
  expressionIndex: ({ definition }) => withDefinition(message("skipped.expressionIndex"), definition),
  partialIndex: ({ definition }) => withDefinition(message("skipped.partialIndex"), definition),
  operatorClass: ({ definition }) => withDefinition(message("skipped.operatorClass"), definition),
  indexMethod: ({ method, definition }) =>
    withDefinition(message("skipped.indexMethod", { method }), definition),
  badIndexName: ({ definition }) => withDefinition(message("skipped.badName"), definition),
  prefixIndex: () => message("skipped.prefixIndex"),
  plainTable: () => message("skipped.plainTable"),
  onlyParentTable: () => message("skipped.onlyParentTable"),
  inheritedColumns: () => message("skipped.inheritedColumns"),
  rowSecurity: () => message("skipped.rowSecurity"),
  storageOption: () => message("skipped.storageOption"),
  collationDropped: () => message("skipped.collationDropped"),
  identitySettings: () => message("skipped.identitySettings"),
  domainExpanded: ({ lost }) =>
    lost.length > 0 ? message("skipped.domainLost", { lost }) : message("skipped.domainExpanded"),
  periodOption: () => message("skipped.periodOption"),
  deleteColumns: () => message("skipped.deleteColumns"),
  constraintComment: () => message("skipped.constraintComment"),
  invalidIndex: () => message("skipped.invalidIndex"),
  indexComment: () => message("skipped.indexComment"),
  usesSequence: ({ expression }) => message("skipped.usesSequence", { expression }),
  unreadableBytes: ({ expression }) => message("skipped.unreadableBytes", { expression }),
  nullablePrimaryKey: () => message("skipped.nullablePrimaryKey"),
  untypedColumn: () => message("skipped.untypedColumn"),
  columnsUnknown: () => message("skipped.columnsUnknown"),
  columnsOnly: () => message("skipped.columnsOnly"),
  columnsOnlyGrant: ({ view }) => message("skipped.columnsOnlyGrant", { view }),
  columnsOnlyLegacy: () => message("skipped.columnsOnlyLegacy"),
  databaseAlias: ({ database }) => message("skipped.databaseAlias", { database }),
  definerDropped: ({ views }) => message("skipped.definerDropped", { count: views }),
  exportAgain: () => message("skipped.exportAgain"),
  viewFunctions: () => message("skipped.viewFunctions"),
  tablespace: () => message("skipped.tablespace"),
  accessMethod: ({ method }) => message("skipped.accessMethod", { method }),
  columnStorage: () => message("skipped.columnStorage"),
  friendlyName: ({ value }) => message("skipped.friendlyName", { value }),
  labels: ({ value }) => message("skipped.labels", { value }),
  expiration: ({ value }) => message("skipped.expiration", { value }),
  partitionExpiration: ({ value }) => message("skipped.partitionExpiration", { value }),
  partitionFilter: ({ value }) => message("skipped.partitionFilter", { value }),
  collationSetting: ({ value }) => message("skipped.collationSetting", { value }),
  roundingMode: ({ value }) => message("skipped.roundingMode", { value }),
  encryptionKey: ({ value }) => message("skipped.encryptionKey", { value }),
  accessControl: () => message("skipped.accessControl"),
  onlyDataset: ({ dataset }) => message("skipped.onlyDataset", { dataset }),
  untestedVersion: ({ product, version, withoutPeriods }) =>
    message(withoutPeriods ? "skipped.untestedVersionPeriods" : "skipped.untestedVersion", {
      product,
      version,
    }),
  notDefinition: () => message("skipped.notDefinition"),
  unappliedChanges: () => message("skipped.unappliedChanges"),
  grantedTables: ({ tables }) => message("skipped.grantedTables", { count: tables }),
  noPrivilege: () => message("skipped.noPrivilege"),
  oldExport: () => message("skipped.oldExport"),
  queryFailed: () => message("skipped.queryFailed"),
};
export const detailText = detailWriter(TEXTS);

export const isNoteCode = (code: string): code is NoteCode => Object.hasOwn(NOTE_NAMES, code);

/** 対象の名前。DB の中の名前がないものには、説明を出す。調べていないものの名前は、その種類 */
export function targetText({ code, name }: Pick<Skipped, "code" | "name">): Text {
  if (code === "wal") return message("skipped.pendingChanges");
  return code === "notChecked" && isNoteCode(name) ? NOTE_NAMES[name] : name;
}

/**
 * サーバーから届いた一覧を、文にできる形か確かめる。画面とサーバーの版が違うときなどに、知らない種類があれば断る。
 * 一部だけを出すと、図に入らなかったものを見落とすため
 */
export function receivedNotes(raw: unknown): Skipped[] {
  const refuse = (code: unknown): never => {
    throw new TextError(unknownText(code));
  };
  if (!Array.isArray(raw)) return refuse(undefined);
  return raw.map((item) => {
    const { code, name, detail, table } = isRecord(item) ? item : refuse(undefined);
    if (typeof code !== "string" || !isNoteCode(code) || typeof name !== "string") return refuse(code);
    const read = readDetail(detail);
    if (read === undefined || read === "unknown")
      return refuse(`${code}.${isRecord(detail) ? detail.code : ""}`);
    return { code, name, detail: read.value, ...(typeof table === "string" ? { table } : {}) };
  });
}

/** 説明の形か確かめる。知らない種類なら unknown、値が合わなければ undefined */
export function readDetail(raw: unknown): { value: Detail } | "unknown" | undefined {
  if (typeof raw === "string") return { value: raw };
  if (!isRecord(raw) || typeof raw.code !== "string") return undefined;
  if (!Object.hasOwn(TEXTS, raw.code)) return "unknown";
  return isDetail(raw) ? { value: raw } : undefined;
}

function isDetail(raw: Record<string, unknown>): raw is Exclude<Detail, string> {
  const { code: _, ...values } = raw;
  // 値は、文字と数だけ。鍵の付いた組を、別の文として扱わない
  const plain = (v: unknown) => ["string", "number", "boolean"].includes(typeof v);
  if (!Object.values(values).every((v) => (Array.isArray(v) ? v.every(plain) : plain(v)))) return false;
  try {
    return readText(detailText(raw as Detail)) !== undefined;
  } catch {
    return false;
  }
}
