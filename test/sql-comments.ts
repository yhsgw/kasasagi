// PostgreSQL が SQL として読む部分だけを取り出す。コメントの中のものが、外に出ていないかを調べるため。

/** 先頭から 1 つずつ読む。文字、名前、$…$ の中の -- は、コメントではない */
const TOKENS =
  /--[^\n\r]*|(?<![\w$])[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|(?<![\w$])(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1|\/\*|[\s\S]/g;

export function withoutComments(sql: string): string {
  let text = "";
  for (const [token] of sql.matchAll(TOKENS)) {
    // 作る SQL には、/* を書かない。出てきたら、名前か訳から漏れたもの
    if (token === "/*") throw new Error("コメントの外に /* がある");
    if (!token.startsWith("--")) text += token;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .join("\n");
}
