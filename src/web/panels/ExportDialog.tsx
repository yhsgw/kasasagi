import { useState } from "react";
import type { Model } from "../../core/model.ts";
import { renderSvg } from "../../core/svg.ts";
import { baseName, download, pngScale, toPng } from "../image.ts";
import type { ViewSettings } from "../viewSettings.ts";
import { Dialog } from "./fields.tsx";

/** 今日の日付(2026-01-31 の形) */
function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function ExportDialog(props: {
  model: Model;
  fileName: string;
  selected: readonly string[];
  settings: ViewSettings;
  /** 図に出していないビューがあるか */
  hidden: boolean;
  onClose(): void;
}) {
  const { model, selected } = props;
  const { mode, detail } = props.settings;
  const [format, setFormat] = useState<"svg" | "png">("svg");
  const [part, setPart] = useState(selected.length > 1);
  const [captioned, setCaptioned] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();

  const render = () =>
    renderSvg(model, {
      mode,
      detail,
      tables: part ? selected : undefined,
      caption: captioned ? `${model.name} ${today()}` : undefined,
    });
  const image = render();
  const tooLarge = format === "png" && pngScale(image.width, image.height) === undefined;

  const run = async (action: () => Promise<void>, done: string, failed: string) => {
    try {
      await action();
      setMessage({ text: done, error: false });
    } catch {
      setMessage({ text: failed, error: true });
    }
  };
  const save = () =>
    run(
      async () => {
        const blob = format === "svg" ? new Blob([image.svg], { type: "image/svg+xml" }) : await toPng(image);
        download(blob, `${baseName(props.fileName)}.${format}`);
      },
      "ファイルに保存しました",
      "PNG を作れませんでした。形式を SVG に変えてください",
    );
  const copy = () =>
    run(
      () => navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(image) })]),
      "画像をコピーしました",
      "コピーできませんでした。「ファイルに保存」を使ってください",
    );

  const radio = (name: string, label: string, checked: boolean, choose: () => void, disabled = false) => (
    <label>
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={() => {
          choose();
          setMessage(undefined);
        }}
      />
      {label}
    </label>
  );

  return (
    <Dialog title="図を書き出す" onClose={props.onClose}>
      <fieldset className="choices">
        <legend>形式</legend>
        {radio("format", "SVG", format === "svg", () => setFormat("svg"))}
        {radio("format", "PNG", format === "png", () => setFormat("png"))}
      </fieldset>
      <fieldset className="choices">
        <legend>範囲</legend>
        {radio("part", "全体", !part, () => setPart(false))}
        {radio(
          "part",
          `選んだテーブル(${selected.length})`,
          part,
          () => setPart(true),
          selected.length === 0,
        )}
      </fieldset>
      <label className="choices">
        <input type="checkbox" checked={captioned} onChange={(e) => setCaptioned(e.target.checked)} />
        モデルの名前と日付を入れる
      </label>
      <p className="hint">
        名前の表示と細かさは、今の図と同じになります。
        {props.hidden && "ビューは、図に出していないので入りません。"}
      </p>
      {tooLarge && (
        <p className="problem" role="alert">
          図が大きすぎて、PNG にできません({image.width}×{image.height})。
          <button type="button" onClick={() => setFormat("svg")}>
            SVG に切り替える
          </button>
        </p>
      )}
      <div className="actions">
        <span role={message?.error ? "alert" : "status"}>{message?.text}</span>
        {format === "png" && (
          <button type="button" disabled={tooLarge} onClick={() => void copy()}>
            画像をコピー
          </button>
        )}
        <button type="button" className="primary" disabled={tooLarge} onClick={() => void save()}>
          ファイルに保存
        </button>
      </div>
    </Dialog>
  );
}
