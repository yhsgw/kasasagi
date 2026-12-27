// npm のページに出る README。リポジトリの中へのリンクと画像を、その版のタグの URL に変える。
// npm が相対リンクをどう扱うかは公式の文書に書かれていないので、npm の扱いに頼らない。
// タグにすると、あとで main の文書が変わっても、その版の説明に届く。
export function packagedReadme(text: string, repository: string, version: string): string {
  return text.replace(
    /(!?)\[([^\]]*)\]\((?!https?:|#)([^)\s]+)\)/g,
    (_, image: string, label: string, path: string) =>
      `${image}[${label}](${repository}/${image ? "raw" : "blob"}/v${version}/${path})`,
  );
}
