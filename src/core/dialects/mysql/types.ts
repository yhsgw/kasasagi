// MySQL の型の名前。別名をそろえ、比較と検査ができるようにする。

/** 別名 → information_schema が返す名前 */
const ALIASES = new Map(
  Object.entries({
    integer: "int",
    int1: "tinyint",
    int2: "smallint",
    int3: "mediumint",
    int4: "int",
    int8: "bigint",
    middleint: "mediumint",
    dec: "decimal",
    fixed: "decimal",
    numeric: "decimal",
    "double precision": "double",
    real: "double",
    float4: "float",
    float8: "double",
    bool: "boolean",
    character: "char",
    "character varying": "varchar",
    "char varying": "varchar",
    varcharacter: "varchar",
    nchar: "char",
    nvarchar: "varchar",
    "national char": "char",
    "national character": "char",
    "national varchar": "varchar",
    "long varchar": "mediumtext",
    long: "mediumtext",
    "long varbinary": "mediumblob",
    geometrycollection: "geomcollection",
  }),
);

/** 括弧の指定。count は値の数、needed は省けないもの、fill は省いたときの値 */
const MODIFIERS = new Map(
  Object.entries({
    char: { count: 1, min: 0, max: 255, fill: "1" },
    varchar: { count: 1, min: 0, max: 16383, needed: true },
    binary: { count: 1, min: 0, max: 255, fill: "1" },
    varbinary: { count: 1, min: 0, max: 65535, needed: true },
    bit: { count: 1, min: 1, max: 64, fill: "1" },
    decimal: { count: 2, min: 1, max: 65, fill: "10,0" },
    time: { count: 1, min: 0, max: 6 },
    datetime: { count: 1, min: 0, max: 6 },
    timestamp: { count: 1, min: 0, max: 6 },
    year: { count: 1, min: 4, max: 4 },
    vector: { count: 1, min: 1, max: 16383, fill: "2048" },
  } as Record<string, { count: number; min: number; max: number; needed?: boolean; fill?: string }>),
);

const INTEGERS: Record<string, number> = { tinyint: 1, smallint: 2, mediumint: 3, int: 4, bigint: 8 };

/** MySQL 9.7 に、はじめからある型(別名をそろえたあとの名前) */
export const BUILTIN_TYPES: ReadonlySet<string> = new Set(
  (
    "tinyint|smallint|mediumint|int|bigint|decimal|float|double|bit|boolean|serial|" +
    "date|time|datetime|timestamp|year|char|varchar|binary|varbinary|" +
    "tinytext|text|mediumtext|longtext|tinyblob|blob|mediumblob|longblob|enum|set|json|vector|" +
    "geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geomcollection"
  ).split("|"),
);

export const ALIAS_NAMES: readonly string[] = [...ALIASES.keys()];

export interface ParsedType {
  /** 別名をそろえた、括弧と符号の指定を除いた名前 */
  base: string;
  /** 括弧の中。ENUM と SET では値の並び */
  modifier: string | undefined;
  unsigned: boolean;
}

/** ENUM と SET の値の並び。引用符の中は、大文字と小文字も空白も保つ */
const VALUES = /^(enum|set)\s*\((\s*'(?:[^']|'')*'\s*(?:,\s*'(?:[^']|'')*'\s*)*)\)$/i;

export function parseType(type: string): ParsedType {
  const spaced = type.trim();
  const values = spaced.match(VALUES);
  if (values) {
    const list = (values[2] as string).match(/'(?:[^']|'')*'/g) ?? [];
    return { base: (values[1] as string).toLowerCase(), modifier: list.join(","), unsigned: false };
  }
  let rest = spaced.toLowerCase().replace(/\s+/g, " ");
  let modifier: string | undefined;
  rest = rest.replace(/\s*\(([^()]*)\)/, (_, inner: string) => {
    modifier = inner.replace(/\s/g, "");
    return "";
  });
  // zerofill は、符号なしの指定を含む
  const unsigned = / (unsigned|zerofill)\b/.test(rest);
  rest = rest.replace(/ (unsigned|signed|zerofill)\b/g, "");
  let base = ALIASES.get(rest) ?? rest;
  if (base === "tinyint" && modifier === "1" && !unsigned)
    return { base: "boolean", modifier: undefined, unsigned };
  // 整数の表示幅は意味を持たず、MySQL も保存しない
  if (base in INTEGERS && modifier !== undefined && /^\d+$/.test(modifier)) modifier = undefined;
  if (base === "year" && modifier === "4") modifier = undefined;
  // float(n) は、精度によって float か double になる
  if (base === "float" && modifier !== undefined && /^\d+$/.test(modifier)) {
    if (Number(modifier) > 24 && Number(modifier) <= 53) base = "double";
    if (Number(modifier) <= 53) modifier = undefined;
  }
  if (base === "decimal" && modifier !== undefined && !modifier.includes(",")) modifier += ",0";
  modifier ??= MODIFIERS.get(base)?.fill;
  if (modifier === "0" && /^(time|datetime|timestamp)$/.test(base)) modifier = undefined;
  return { base, modifier, unsigned };
}

/** 書き方の違いをなくした型。同じ型なら、同じ文字列になる */
export function canonicalType(type: string): string {
  const { base, modifier, unsigned } = parseType(type);
  return `${base}${modifier === undefined ? "" : `(${modifier})`}${unsigned ? " unsigned" : ""}`;
}

export const isInteger = (type: string): boolean => parseType(type).base in INTEGERS;
export const isSerial = (type: string): boolean => parseType(type).base === "serial";

/**
 * 型の書き方として受け付けられないときに理由を返す。
 * 引用符は ENUM と SET の値だけに認める。文の区切りやコメントになる文字は、引用符の中でも認めない。
 */
export function typeProblem(type: string): string | undefined {
  if (type.trim() === "") return "型を入力してください";
  if (type !== type.trim()) return "型の前後に空白は使えません";
  const outside = VALUES.test(type) ? type.replace(/'(?:[^']|'')*'/g, "") : type;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を断るため
  const unsafe = /;|--|\/\*|\\|[\u0000-\u001f\u007f]/.test(type);
  if (unsafe || !/^[\p{L}\p{N}_$ .(),]+$/u.test(outside)) return "型に使えない文字が含まれています";
  return undefined;
}

/** ほかの DB の型を書いたときの、代わりの案 */
const HINTS = new Map(
  Object.entries({
    timestamptz: "timestamp",
    "timestamp with time zone": "timestamp",
    timetz: "time",
    uuid: "char(36)",
    jsonb: "json",
    bytea: "longblob",
    clob: "longtext",
    money: "decimal(19,4)",
    inet: "varchar(45)",
    bigserial: "bigint と自動採番",
    smallserial: "smallint と自動採番",
    string: "varchar",
    int64: "bigint",
  }),
);

/** 型の誤り。DDL を流すと失敗するものを返す */
export function typeError(type: string): string | undefined {
  const { base, modifier, unsigned } = parseType(type);
  const open = type.replace(/'(?:[^']|'')*'/g, "");
  if ((open.match(/\(/g)?.length ?? 0) !== (open.match(/\)/g)?.length ?? 0)) {
    return `型 ${type} の括弧が閉じていません`;
  }
  if (!BUILTIN_TYPES.has(base)) {
    const hint = HINTS.get(base);
    return `型 ${type} は MySQL にありません${hint ? `。${hint} などを使ってください` : ""}`;
  }
  if (base === "enum" || base === "set") {
    return VALUES.test(type.trim())
      ? undefined
      : `型 ${base} には、${base}('a','b') のように値を書いてください`;
  }
  if (unsigned && !(base in INTEGERS) && !["decimal", "float", "double"].includes(base)) {
    return `型 ${base} に、unsigned は付けられません`;
  }
  const rule = MODIFIERS.get(base);
  if (modifier === undefined) {
    return rule?.needed ? `型 ${base} には、${base}(255) のように長さを書いてください` : undefined;
  }
  // float(M,D) と double(M,D) は、非推奨だが使える
  if ((base === "float" || base === "double") && /^\d+,\d+$/.test(modifier)) return undefined;
  if (/^(text|blob)$/.test(base) && /^\d+$/.test(modifier)) return undefined;
  if (!rule) return `型 ${base} に、括弧の指定は付けられません`;
  const parts = modifier.split(",");
  const numbers = parts.map(Number);
  if (parts.length > rule.count || parts.includes("") || !numbers.every(Number.isInteger)) {
    return `型 ${type} の括弧の指定が正しくありません`;
  }
  const [first = 0, second = 0] = numbers;
  if (first < rule.min || first > rule.max) {
    return `型 ${type} の括弧の値は、${rule.min} から ${rule.max} の範囲で指定してください`;
  }
  if (base === "decimal" && (second > 30 || second > first)) {
    return `型 ${type} の小数の桁数は、30 以下で、全体の桁数以下にしてください`;
  }
  return undefined;
}

/** serial は採番の指定なので、参照する側では元の整数型にする */
export const referenceType = (type: string): string => (isSerial(type) ? "bigint unsigned" : type);

/**
 * 外部キーの両側の型の相性。整数は、大きさと符号まで同じでなければ参照できない。
 * decimal は、桁数や符号が違っても外部キーを作れるが、公式の文書は同じにするよう求めている。
 */
export function comparable(parent: string, child: string): "same" | "differs" | "impossible" {
  const text = (t: ParsedType) => /^(var)?char$/.test(t.base);
  const binary = (t: ParsedType) => /^(var)?binary$/.test(t.base);
  const [a, b] = [parseType(parent), parseType(child)];
  if ((text(a) && text(b)) || (binary(a) && binary(b))) return "same";
  if (canonicalType(parent) === canonicalType(child)) return "same";
  // 日時の小数点以下の桁数と、boolean と tinyint の書き方の違いは、参照を妨げない
  const base = (t: ParsedType) => (t.base === "boolean" ? "tinyint" : t.base);
  if (base(a) !== base(b)) return "impossible";
  if (a.base === "decimal") return "differs";
  return a.unsigned === b.unsigned ? "same" : "impossible";
}

/** 行の中で占めるバイト数。文字は utf8mb4 の 4 バイトで数える */
export function byteSize(type: string): number {
  const { base, modifier } = parseType(type);
  const n = Number(modifier?.split(",")[0] ?? 0);
  if (base in INTEGERS) return INTEGERS[base] as number;
  switch (base) {
    case "boolean":
    case "year":
      return 1;
    case "serial":
    case "double":
      return 8;
    case "float":
    case "timestamp":
      return 4;
    case "date":
    case "time":
      return 3;
    case "datetime":
      return 5;
    case "decimal":
      return Math.ceil(n / 2) + 1;
    case "bit":
      return Math.ceil(n / 8);
    case "char":
      return n * 4;
    case "varchar":
      return n * 4 + (n * 4 > 255 ? 2 : 1);
    case "binary":
      return n;
    case "varbinary":
      return n + (n > 255 ? 2 : 1);
    case "enum":
      return 2;
    case "set":
      return 8;
    default:
      // 長い値は行の外に置かれ、行には長さと場所だけが入る
      return 12;
  }
}

/** 長さを決めない限り、索引やキーに使えない型 */
export const isLarge = (type: string): boolean =>
  /(text|blob)$|^(json|vector|geometry|point|linestring|polygon|multi.*|geomcollection)$/.test(
    parseType(type).base,
  );
