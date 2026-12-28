import { useState } from "react";
import type { Model } from "../../core/model.ts";
import { renderSvg } from "../../core/svg.ts";
import type { Key } from "../../i18n/message.ts";
import { baseName, download, pngScale, toPng } from "../image.ts";
import { useText } from "../text.tsx";
import type { ViewSettings } from "../viewSettings.ts";
import { Dialog } from "./fields.tsx";

type ExportText = Extract<Key, "export.saved" | "export.pngFailed" | "export.copied" | "export.copyFailed">;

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
  const t = useText();
  const { mode, detail } = props.settings;
  const [format, setFormat] = useState<"svg" | "png">("svg");
  const [part, setPart] = useState(selected.length > 1);
  const [captioned, setCaptioned] = useState(false);
  const [message, setMessage] = useState<{ text: ExportText; error: boolean }>();

  const render = () =>
    renderSvg(model, {
      mode,
      detail,
      language: t.language,
      tables: part ? selected : undefined,
      caption: captioned ? `${model.name} ${today()}` : undefined,
    });
  const image = render();
  const tooLarge = format === "png" && pngScale(image.width, image.height) === undefined;

  const run = async (action: () => Promise<void>, done: ExportText, failed: ExportText) => {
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
      "export.saved",
      "export.pngFailed",
    );
  const copy = () =>
    run(
      () => navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(image) })]),
      "export.copied",
      "export.copyFailed",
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
    <Dialog title={t("export.title")} onClose={props.onClose}>
      <fieldset className="choices">
        <legend>{t("export.format")}</legend>
        {radio("format", "SVG", format === "svg", () => setFormat("svg"))}
        {radio("format", "PNG", format === "png", () => setFormat("png"))}
      </fieldset>
      <fieldset className="choices">
        <legend>{t("export.part")}</legend>
        {radio("part", t("export.all"), !part, () => setPart(false))}
        {radio(
          "part",
          t("export.selected", { count: selected.length }),
          part,
          () => setPart(true),
          selected.length === 0,
        )}
      </fieldset>
      <label className="choices">
        <input type="checkbox" checked={captioned} onChange={(e) => setCaptioned(e.target.checked)} />
        {t("export.caption")}
      </label>
      <p className="hint">{t(props.hidden ? "export.hintNoViews" : "export.hint")}</p>
      {tooLarge && (
        <p className="problem" role="alert">
          {t("export.tooLarge", { width: String(image.width), height: String(image.height) })}
          <button type="button" onClick={() => setFormat("svg")}>
            {t("export.useSvg")}
          </button>
        </p>
      )}
      <div className="actions">
        <span role={message?.error ? "alert" : "status"}>{message && t(message.text)}</span>
        {format === "png" && (
          <button type="button" disabled={tooLarge} onClick={() => void copy()}>
            {t("export.copyImage")}
          </button>
        )}
        <button type="button" className="primary" disabled={tooLarge} onClick={() => void save()}>
          {t("common.saveToFile")}
        </button>
      </div>
    </Dialog>
  );
}
