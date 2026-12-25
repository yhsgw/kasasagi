// SQL の式の、文字列としての見方。

/** 文字列の中の引用符の書き方。backslash は、\\' も認める DB */
const TOKENS = {
  doubled: /'(?:[^']|'')*'|[()]|[^'()]+/g,
  backslash: /'(?:[^'\\]|''|\\.)*'|[()]|[^'()]+/gs,
};

/** 式の全体が、1 組の括弧で囲まれているか */
export function isWrapped(expression: string, quoting: keyof typeof TOKENS): boolean {
  let depth = 0;
  for (const m of expression.matchAll(TOKENS[quoting])) {
    if (m[0] === "(") depth++;
    else if (m[0] === ")") depth--;
    if (depth === 0) return m[0] === ")" && m.index === expression.length - 1;
  }
  return false;
}
