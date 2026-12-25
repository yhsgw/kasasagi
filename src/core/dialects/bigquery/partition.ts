// パーティションの式。BigQuery で使える形は決まっているので、その形だけを読む。

const NAME = "(?<column>`[^`]+`|[\\p{L}_][\\p{L}\\p{M}\\p{N}_]*)";
const form = (source: string) =>
  new RegExp(`^${source.replaceAll(" ", "\\s*").replace("NAME", NAME)}$`, "iud");
const UNITS = "(?:DAY|HOUR|MONTH|YEAR)";

/** 式の形と、カラムに使える型 */
const FORMS: [RegExp, string[]][] = [
  [form("NAME"), ["DATE"]],
  [form("DATE \\( NAME \\)"), ["TIMESTAMP", "DATETIME"]],
  [form(`DATETIME_TRUNC \\( NAME , ${UNITS} \\)`), ["DATETIME"]],
  [form(`TIMESTAMP_TRUNC \\( NAME , ${UNITS} \\)`), ["TIMESTAMP"]],
  [form("DATE_TRUNC \\( NAME , (?:MONTH|YEAR) \\)"), ["DATE"]],
  [form("RANGE_BUCKET \\( NAME , GENERATE_ARRAY \\( -?\\d+ , -?\\d+ (?:, \\d+ )?\\) \\)"), ["INT64"]],
];

/** 取り込んだ時刻で分けるときに、カラムの代わりに書く名前 */
const INGESTION = ["_PARTITIONDATE", "_PARTITIONTIME"];

export interface Partition {
  /** 使っているカラム。取り込んだ時刻で分けるときはない */
  column?: string;
  /** カラムに使える型 */
  types: string[];
  /** 式の中の、カラムの名前の位置 */
  range: [number, number];
}

/** 使える形でなければ undefined */
export function parsePartition(expression: string): Partition | undefined {
  for (const [pattern, types] of FORMS) {
    const m = pattern.exec(expression);
    const written = m?.groups?.column;
    const range = m?.indices?.groups?.column;
    if (written === undefined || !range) continue;
    if (!INGESTION.includes(written.toUpperCase()))
      return { column: written.replaceAll("`", ""), types, range };
    const valid = /^(_PARTITIONDATE|(DATE|TIMESTAMP_TRUNC)\s*\(\s*_PARTITIONTIME\b.*)$/i.test(expression);
    return valid ? { types, range } : undefined;
  }
  return undefined;
}

export const partitionColumn = (expression: string): string | undefined => parsePartition(expression)?.column;

/** 式の中のカラムの名前を書き換える */
export function withPartitionColumn(expression: string, name: string): string {
  const range = parsePartition(expression)?.range;
  if (!range) return expression;
  const written = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `\`${name}\``;
  return expression.slice(0, range[0]) + written + expression.slice(range[1]);
}

/** カラムの型から作れる式の案 */
export function partitionExamples(columns: readonly { name: string; type: string | undefined }[]): string[] {
  const forms: Record<string, string[] | undefined> = {
    DATE: ["x", "DATE_TRUNC(x, MONTH)"],
    TIMESTAMP: ["DATE(x)", "TIMESTAMP_TRUNC(x, MONTH)"],
    DATETIME: ["DATE(x)", "DATETIME_TRUNC(x, MONTH)"],
    INT64: ["RANGE_BUCKET(x, GENERATE_ARRAY(0, 1000, 10))"],
  };
  return [
    ...columns.flatMap((c) => (forms[c.type ?? ""] ?? []).map((f) => withPartitionColumn(f, c.name))),
    "_PARTITIONDATE",
  ];
}
