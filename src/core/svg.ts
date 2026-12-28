// 図を、1 つの SVG にする。外部のファイルを参照せず、見えている内容だけを入れる。

import type { Language } from "../i18n/languages.ts";
import { translator } from "../i18n/message.ts";
import {
  arrow,
  columnOffset,
  columnTypeLabel,
  connect,
  DASH_ARRAY,
  type Detail,
  DOT_ARRAY,
  displayName,
  endMark,
  HEADER,
  isIdentifying,
  KIND_SCALE,
  type NameMode,
  ROW,
  routePath,
  shownColumns,
  tableSize,
  textWidth,
} from "./geometry.ts";
import { isView, itemsOf, type Model, own, parentCardinality, viewKind } from "./model.ts";
import { viewLinks } from "./views.ts";

export interface SvgOptions {
  mode: NameMode;
  detail: Detail;
  /** 図に書く、ビューの種類の言語 */
  language: Language;
  /** 書き出すテーブル。省くと全体 */
  tables?: readonly string[] | undefined;
  /** 左上に書く文。省くと、図の内容だけにする */
  caption?: string | undefined;
}

const MARGIN = 40;
const CAPTION = 30;
const FONT = "system-ui, 'Hiragino Sans', 'Noto Sans JP', 'Noto Sans CJK JP', sans-serif";
const INK = "#1f2a33";
const MUTED = "#61707c";
const ACCENT = "#0b6e6e";
const TABLE = { line: "#7d8f9c", head: "#e6edf2", text: INK };
const VIEW = { line: "#75609c", head: "#ebe3f7", text: INK };
const MATERIALIZED = { line: "#75609c", head: "#5d4a86", text: "#fff" };

/** XML に書けない文字を除き、記号を置き換える。文字も属性も、必ずこれを通す */
function escapeXml(text: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return (
    text
      .toWellFormed()
      // biome-ignore lint/suspicious/noControlCharactersInRegex: XML に書けない文字を除くため
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/[&<>"']/g, (c) => entities[c] as string)
  );
}

/** 幅に収まらない文字を省く */
function fit(text: string, width: number): string {
  if (textWidth(text) <= width) return text;
  const letters = [...text];
  while (letters.length > 0 && textWidth(`${letters.join("")}…`) > width) letters.pop();
  return `${letters.join("")}…`;
}

export function renderSvg(model: Model, options: SvgOptions): { svg: string; width: number; height: number } {
  const { mode, detail, caption } = options;
  const wanted = options.tables && new Set(options.tables);
  const foreignKeys = new Map<string, Set<string>>();
  for (const { child } of model.relations) {
    const keys = foreignKeys.get(child.table) ?? new Set();
    for (const c of child.columns) keys.add(c);
    foreignKeys.set(child.table, keys);
  }
  const boxes = itemsOf(model)
    .filter((t) => wanted?.has(t.name) ?? true)
    .map((table) => {
      const fk = foreignKeys.get(table.name) ?? new Set<string>();
      const columns = shownColumns(table, fk, detail);
      const size = tableSize(model, table, mode, detail === "all" ? undefined : columns);
      return { table, fk, columns, ...(own(model.layout, table.name) ?? { x: 0, y: 0 }), ...size };
    });
  const byName = new Map(boxes.map((b) => [b.table.name, b]));

  const lines = model.relations.flatMap((r) => {
    const parent = byName.get(r.parent.table);
    const child = byName.get(r.child.table);
    if (!parent || !child) return [];
    const [from, to] = connect(
      parent,
      columnOffset(parent.columns, r.parent.columns[0]),
      child,
      columnOffset(child.columns, r.child.columns[0]),
    );
    const dash =
      !isView(child.table) && isIdentifying(child.table, r) ? "" : ` stroke-dasharray="${DASH_ARRAY}"`;
    return [
      `<g class="relation"><path d="${routePath(from, to)}"${dash}/>` +
        `<path d="${endMark(from, parentCardinality(model, r))}" fill="#fff"/>` +
        `<path d="${endMark(to, r.childCardinality)}" fill="#fff"/></g>`,
    ];
  });

  const viewLines = viewLinks(model).flatMap(({ source, view }) => {
    const [a, b] = [byName.get(source), byName.get(view)];
    if (!a || !b) return [];
    const [from, to] = connect(a, HEADER / 2, b, HEADER / 2);
    return [
      `<g class="view-line"><path d="${routePath(from, to)}" stroke-dasharray="${DOT_ARRAY}"/>` +
        `<path d="${arrow(to)}" fill="#fff"/></g>`,
    ];
  });

  const tables = boxes.map(({ table, fk, columns, x, y, width, height }) => {
    const text = (at: number, row: number, body: string, attributes = "") =>
      `<text x="${at}" y="${row}"${attributes}>${escapeXml(body)}</text>`;
    const rows = columns.map((c, i) => {
      const line = HEADER + i * ROW + 15.5;
      const isKey = !isView(table) && table.primaryKey?.columns.includes(c.name) === true;
      const mark = isKey ? "PK" : fk.has(c.name) ? "FK" : "";
      const type = columnTypeLabel(model, c, mode);
      const typeAt = Math.max(width - 10 - textWidth(type), 60);
      return (
        '<g class="column">' +
        (mark
          ? text(15, line, mark, ` font-size="9" text-anchor="middle" fill="${isKey ? ACCENT : MUTED}"`)
          : "") +
        text(
          30,
          line,
          fit(displayName(c, mode), typeAt - 36),
          isKey || ("notNull" in c && c.notNull) ? ' font-weight="600"' : "",
        ) +
        text(width - 10, line, fit(type, width - 10 - typeAt), ` text-anchor="end" fill="${MUTED}"`) +
        "</g>"
      );
    });
    // 入れ子の svg は枠の外を描かないので、文字の幅の見積もりが外れても、隣にはみ出さない
    const kind = viewKind(table);
    const label = kind && translator(options.language)(`term.${kind}`);
    const doubled = isView(table) && table.materialized === true;
    const [name, color, radius] = !isView(table)
      ? ["table", TABLE, 5]
      : doubled
        ? ["view materialized", MATERIALIZED, 11]
        : ["view", VIEW, 11];
    const aside = label === undefined ? 0 : textWidth(label) * KIND_SCALE + 10;
    const plain = color === TABLE;
    return (
      `<svg class="${name}" x="${x}" y="${y}" width="${width}" height="${height}">` +
      `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${radius}" fill="#fff" stroke="${color.line}"/>` +
      `<path d="M1,${HEADER - 0.5} V${radius + 1} a${radius},${radius} 0 0,1 ${radius},-${radius} H${width - radius - 1} a${radius},${radius} 0 0,1 ${radius},${radius} V${HEADER - 0.5} z" fill="${color.head}"/>` +
      (doubled
        ? `<rect x="3.5" y="3.5" width="${width - 7}" height="${height - 7}" rx="8" fill="none" stroke="${color.line}"/>`
        : "") +
      text(
        10,
        20,
        fit(displayName(table, mode), width - 20 - aside),
        ` font-weight="600"${plain ? "" : ` fill="${color.text}"`}`,
      ) +
      (label === undefined
        ? ""
        : text(width - 10, 19.5, label, ` font-size="10.5" text-anchor="end" fill="${color.text}"`)) +
      `${rows.join("")}</svg>`
    );
  });

  const left = Math.min(...boxes.map((b) => b.x)) - MARGIN;
  const top = Math.min(...boxes.map((b) => b.y)) - MARGIN - (caption === undefined ? 0 : CAPTION);
  const right = Math.max(...boxes.map((b) => b.x + b.width)) + MARGIN;
  const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + MARGIN;
  const [x, y, width, height] =
    boxes.length > 0 ? [left, top, right - left, bottom - top] : [0, 0, MARGIN * 2, MARGIN * 2];
  const heading =
    caption === undefined
      ? []
      : [
          `<text x="${x + MARGIN}" y="${y + MARGIN}" font-size="16" font-weight="600">${escapeXml(caption)}</text>`,
        ];
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}" font-family="${FONT}" font-size="12.5" fill="${INK}">`,
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fff"/>`,
    ...heading,
    '<g fill="none" stroke="#566773" stroke-width="1.4">',
    ...lines,
    "</g>",
    ...(viewLines.length > 0
      ? [`<g fill="none" stroke="${VIEW.line}" stroke-width="1.4">`, ...viewLines, "</g>"]
      : []),
    ...tables,
    "</svg>",
    "",
  ].join("\n");
  return { svg, width, height };
}
