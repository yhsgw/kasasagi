// SVG を PNG に変える。画像には、描いた内容のほかは入らない。

/** ブラウザが扱える大きさの目安。これを超えると、画像が空になることがある */
const MAX_SIDE = 16_384;
const MAX_AREA = 100_000_000;

/** PNG にするときの倍率。大きすぎて等倍でも作れなければ undefined */
export function pngScale(width: number, height: number): number | undefined {
  const largest = Math.min(MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
  return largest < 1 ? undefined : Math.min(largest, 2);
}

export async function toPng(image: { svg: string; width: number; height: number }): Promise<Blob> {
  const scale = pngScale(image.width, image.height);
  if (scale === undefined) throw new Error("図が大きすぎます");
  const source = new Image();
  source.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.svg)}`;
  await source.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(image.width * scale);
  canvas.height = Math.floor(image.height * scale);
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("画像を作れませんでした"))),
      "image/png",
    );
  });
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** 保存するファイルの名前の、拡張子を除いた部分 */
export const baseName = (fileName: string): string => fileName.replace(/\.kasasagi\.json$/, "");
