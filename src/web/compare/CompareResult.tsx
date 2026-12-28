// 比べた結果の一覧と、選んだ 1 件の詳しい内容。比べる欄と、衝突の画面の両方で使う。
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Difference } from "../../core/compare/diff.ts";
import { canReview, type Ignored, isHistory, type Report } from "../../core/compare/evaluate.ts";
import { candidateKey, countsOf, headline, listRows, ownerOf, type Row } from "../../core/compare/listing.ts";
import {
  type Description,
  describeDifference,
  describeNote,
  describeReasons,
  formatReport,
  fullText,
  notCompared,
  noteText,
  PARTIAL,
  type Part,
  sidesOf,
} from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { itemsOf, type Model } from "../../core/model.ts";
import { Dialog } from "../panels/fields.tsx";
import { describeRefusal, isShown, type Message } from "./adoption-text.ts";
import { type ListRow, RowList } from "./RowList.tsx";
import type { Adoption } from "./useAdoption.ts";
import type { ComparisonState } from "./useComparison.ts";

type Shown = Row & ListRow;
const NOTHING: Message = { text: "" };
const NOT_ADOPTABLE = "図にできない定義なので、取り入れられません。";

/** 値を、見えない文字も見える形にして 1 行で書く */
const plain = (parts: readonly Part[]): string =>
  parts.map((p) => visible(typeof p === "string" ? p : p.code)).join("");
/** 改行だけを残す */
const lines = (text: string): string => text.split("\n").map(visible).join("\n");

function Parts({ parts }: { parts: readonly Part[] }) {
  return parts.map((p, i) => (typeof p === "string" ? p : <code key={i}>{visible(p.code)}</code>));
}

const SIGNS = { add: "+", remove: "−", change: "~", rename: "→" } as const;

/** 印と、その読み方 */
function signOf(d: Difference, past: boolean): [sign: string, name: string] {
  if (d.certainty === "review") return ["!", "要確認"];
  if (d.certainty === "unreadable") return ["?", "比べられない"];
  // 前の内容にだけあるものは、消したもの
  if (past && d.op === "add") return [SIGNS.remove, "削除"];
  if (past && d.op === "remove") return [SIGNS.add, "追加"];
  // 向きの分かる矢印は、前の内容から変えた名前だけに使う
  if (!past && d.op === "rename") return ["↔", "改名"];
  return [SIGNS[d.op], d.op === "rename" ? "改名" : "違い"];
}

const OBJECT = { table: "テーブル", column: "カラム" } as const;

export function CompareResult(props: {
  report: Report;
  state: ComparisonState;
  mine: Model;
  ignore: readonly Ignored[];
  onIgnore(ignore: readonly Ignored[]): void;
  /** 選んだ行のテーブル。図のないところでは省く */
  onPick?: (table: string, column: string | undefined) => void;
  /** 図へ移る */
  onGo?: (table: string, column: string | undefined) => void;
  /** 出したらすぐに、一覧へフォーカスを移すか */
  autoFocus?: boolean;
  /** 選んで取り入れる操作。取り入れられない相手では省く */
  adoption?: Adoption | undefined;
  /** 一覧の下に出す、取り入れるための欄 */
  footer?: ((listId: string, focus: () => void) => ReactNode) | undefined;
}) {
  const { report, mine, ignore, adoption } = props;
  const [showsReviewed, setShowsReviewed] = useState(false);
  const [chosen, setChosen] = useState<{ key: string; at: number }>();
  const [message, setMessage] = useState<Message>(NOTHING);
  const [sql, setSql] = useState<Difference>();
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  const rows = useMemo(
    () => listRows(report, showsReviewed).map((r): Shown => ({ ...r, heading: r.type === "head" })),
    [report, showsReviewed],
  );
  const labels = useMemo(() => new Map(itemsOf(mine).map((t) => [t.name, t.logicalName])), [mine]);
  /** 確認済みにするなどで行が消えたら、同じところにある次の行を選ぶ */
  const at = useMemo(() => {
    if (!chosen) return -1;
    const same =
      rows[chosen.at]?.key === chosen.key ? chosen.at : rows.findIndex((r) => r.key === chosen.key);
    if (same >= 0) return same;
    const next = rows.findIndex((r, i) => i >= chosen.at && !r.heading);
    return next >= 0 ? next : rows.findLastIndex((r) => !r.heading);
  }, [rows, chosen]);
  const row = rows[at];

  const { autoFocus } = props;
  useEffect(() => {
    if (autoFocus) box.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  /** 行が指す、手元のテーブルとカラム */
  const targetOf = (r: Shown | undefined): [string, string | undefined] | undefined => {
    if (r?.type === "candidate") {
      const { table, mine } = r.candidate;
      return table === undefined ? [mine, undefined] : [table, mine];
    }
    if (r?.type !== "difference") return undefined;
    const owner = ownerOf(r.item);
    if (owner === undefined || !labels.has(owner) || (r.item.table === undefined && r.item.op === "add"))
      return undefined;
    const known = r.item.object === "column" && r.item.op !== "add";
    return [owner, known ? r.item.name : undefined];
  };
  const target = targetOf(row);
  const move = (at: number) => {
    const next = rows[at];
    if (!next) return;
    setChosen({ key: next.key, at });
    setMessage(NOTHING);
    const found = targetOf(next);
    if (found) props.onPick?.(...found);
  };
  const go = (at: number) => {
    const found = targetOf(rows[at]);
    if (found) props.onGo?.(...found);
  };
  /** 押したボタンが消えても、続けて操作できるように、一覧へ戻す */
  const done = (message: string | Message) => {
    if (row) setChosen({ key: row.key, at });
    setMessage(typeof message === "string" ? { text: message } : message);
    box.current?.focus({ preventScroll: true });
  };

  /** 取り入れるものに選ぶか、外す。取り入れられないものなら、理由を出す */
  const choose = (i: number) => {
    const r = rows[i];
    if (!adoption || !r || r.heading) return;
    // 印を押したときも、行を選んだときと同じように、図で見せる
    if (chosen?.key !== r.key) move(i);
    if (r.type === "difference") setMessage(adoption.toggle([r.item.id], !adoption.chosen.has(r.item.id)));
    else if (r.type === "note") setMessage({ text: NOT_ADOPTABLE, refusal: "note" });
    else if (r.type === "candidate") setMessage({ text: "改名として扱うかどうかを、先に決めてください" });
  };
  const checkedOf = (r: Shown): boolean | undefined =>
    !adoption || r.type !== "difference" || adoption.plan.blocked.has(r.item.id)
      ? undefined
      : adoption.chosen.has(r.item.id);

  const drawRow = (r: Shown) => {
    if (r.type === "head") {
      const logical = r.name === undefined ? undefined : labels.get(r.name);
      return {
        label: r.title,
        content: (
          <>
            <b>{visible(r.title)}</b>
            {logical !== undefined && <small>{visible(logical)}</small>}
            <small className="count">{r.count}</small>
          </>
        ),
      };
    }
    if (r.type === "unused")
      return { label: `使っていない記録 ${visible(r.id)}`, content: <span>{visible(r.id)}</span> };
    if (r.type === "candidate") {
      const { object, mine, theirs } = r.candidate;
      const text = `${mine} と ${theirs} は、同じ${OBJECT[object]}かもしれません`;
      return {
        label: `改名かもしれない: ${visible(r.candidate.table ? `${r.candidate.table}. ${text}` : text)}`,
        className: "candidate",
        content: (
          <>
            <i>?</i>
            <span>{visible(text)}</span>
          </>
        ),
      };
    }
    const [sign, name] =
      r.type === "note" ? ["・", "比べていない"] : signOf(r.item, isHistory(report.theirs));
    const { place, what, body } =
      r.type === "note" ? describeNote(r.item, report) : describeDifference(r.item, report);
    // テーブルの名前は見出しにあるので、画面ではカラムなどの名前だけを出す
    const short = r.type === "difference" && r.item.table !== undefined ? r.item.name : "";
    const shown = r.type === "note" ? place : short;
    const checked = checkedOf(r);
    const refused = adoption && checked === undefined ? "(取り入れられません)" : "";
    return {
      label: `${r.reviewed ? "確認済み " : ""}${name}: ${visible(place)} ${what}: ${plain(body)}${refused}`,
      ...(checked === undefined ? {} : { checked }),
      className: r.reviewed ? "reviewed" : r.type === "note" ? "note" : r.item.certainty,
      content: (
        <>
          <i>{r.reviewed ? "✓" : sign}</i>
          <span>
            {shown !== "" && <b>{visible(shown)} </b>}
            {what}: <Parts parts={body} />
          </span>
        </>
      ),
    };
  };

  const counts = countsOf(report);
  const ignored = (group: Ignored) => report.ignored[group];
  const toggle = (group: Ignored, label: string) => (
    <label>
      <input
        type="checkbox"
        checked={!ignore.includes(group)}
        onChange={(e) =>
          props.onIgnore(e.target.checked ? ignore.filter((g) => g !== group) : [...ignore, group])
        }
      />
      {label}
      {ignored(group) !== undefined && <small>(出していない {ignored(group)} 件)</small>}
    </label>
  );
  const notices = [
    ...report.information.map((n) => {
      const { kind, name, detail } = noteText(n);
      return [kind, visible(name), visible(detail)].filter((x) => x !== "").join(" ");
    }),
    ...(report.moved > 0 ? [`図の位置だけが違うものが ${report.moved} 件あります(違いには数えません)`] : []),
  ];
  const quiet = headline(report);
  return (
    <div className="compare-result">
      <div className="summary">
        <ul className="counts" aria-label="件数">
          <li>違い {counts.sure}</li>
          {!isHistory(report.theirs) && <li>改名かもしれない {counts.candidates}</li>}
          <li>要確認 {counts.review}</li>
          {counts.unreadable > 0 && <li>比べられない {counts.unreadable}</li>}
          <li>比べていない {counts.notCompared}</li>
        </ul>
        {quiet !== undefined && <p className="headline">{quiet}</p>}
        {report.theirs.partial && <p className="problem">{PARTIAL.join("")}</p>}
        {notCompared(report.theirs).map((text) => (
          <p className="hint" key={text}>
            {text}。
          </p>
        ))}
        {notices.length > 0 && (
          <details open={notices.length <= 3}>
            <summary>お知らせ {notices.length} 件</summary>
            <ul>
              {notices.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </details>
        )}
        <fieldset className="choices" aria-label="一覧に出すもの">
          {toggle("definition", "定義")}
          {toggle("description", "説明")}
          {toggle("order", "カラムの順")}
          {report.reviewed.length + report.unusedReviews.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={showsReviewed}
                onChange={(e) => setShowsReviewed(e.target.checked)}
              />
              確認済み {report.reviewed.length}
              {report.unusedReviews.length > 0 && (
                <small>(使っていない記録 {report.unusedReviews.length})</small>
              )}
            </label>
          )}
        </fieldset>
      </div>
      {rows.length > 0 && (
        <RowList
          rows={rows}
          at={at}
          onMove={move}
          onOpen={go}
          onToggle={adoption && choose}
          describedBy={adoption && `${id}-how`}
          label="違いの一覧"
          id={id}
          box={box}
        >
          {drawRow}
        </RowList>
      )}
      {props.footer?.(`${id}-how`, () => {
        setMessage(NOTHING);
        box.current?.focus({ preventScroll: true });
      })}
      <p className="message-line" role="status">
        {message.text}
      </p>
      {row && !row.heading && (
        <Detail
          {...props}
          key={row.key}
          row={row}
          message={message}
          target={target && props.onGo ? () => go(at) : undefined}
          onSql={setSql}
          onDone={done}
        />
      )}
      {sql && <SqlDialog item={sql} sides={sidesOf(report.theirs)} onClose={() => setSql(undefined)} />}
    </div>
  );
}

/** 選んだ 1 件の、値の全部と、できること */
function Detail(props: {
  row: Shown;
  report: Report;
  state: ComparisonState;
  mine: Model;
  target: (() => void) | undefined;
  adoption?: Adoption | undefined;
  /** すぐ上に出している知らせ。同じことを重ねて出さない */
  message: Message;
  onSql(d: Difference): void;
  onDone(message: string | Message): void;
}) {
  const { row, report, state, adoption, onDone } = props;
  const [busy, setBusy] = useState(false);
  const sides = sidesOf(report.theirs);

  const act = (label: string, run: () => Promise<boolean>, text: string) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void run().then((ok) => {
          setBusy(false);
          if (ok) onDone(text);
        });
      }}
    >
      {label}
    </button>
  );
  const show = props.target && (
    <button type="button" onClick={props.target}>
      図で見る
    </button>
  );
  const frame = (title: string, body: ReactNode, buttons: ReactNode) => (
    <section className="detail" aria-label="選んだ違い">
      <h3>{title}</h3>
      {body}
      <div className="actions">
        {show}
        {buttons}
      </div>
    </section>
  );

  if (row.type === "head") return null;
  if (row.type === "unused")
    return frame(
      row.id,
      <p>この記録に当てはまる違いは、今はありません。</p>,
      state.canRecord && act("記録を消す", () => state.forget(row.id), "記録を消しました"),
    );
  if (row.type === "candidate") {
    const { candidate: c } = row;
    return frame(
      visible(c.table === undefined ? c.mine : `${c.table} のカラム`),
      <p>
        <code>{visible(c.mine)}</code> と <code>{visible(c.theirs)}</code> は、同じ{OBJECT[c.object]}ですか(
        {describeReasons(c)})
      </p>,
      <>
        <button
          type="button"
          onClick={() => {
            state.pair(c);
            onDone("改名として比べ直しました");
          }}
        >
          改名として扱う
        </button>
        <button
          type="button"
          onClick={() => {
            state.dismiss(candidateKey(c));
            onDone("別のものとして扱います");
          }}
        >
          別のものとして扱う
        </button>
      </>,
    );
  }

  const { item } = row;
  const isNote = row.type === "note";
  const text: Description =
    row.type === "note" ? describeNote(row.item, report) : describeDifference(row.item, report);
  const record =
    !isHistory(report.theirs) &&
    state.canRecord &&
    canReview(item) &&
    (row.reviewed
      ? act("確認済みを取り消す", () => state.forget(item.id), "確認済みを取り消しました")
      : act("確認済みにする", () => state.review(item), `確認済みにしました(${report.reviewedFile})`));
  const reasons = text.why.map((w, i) => (
    <p className="hint" key={i}>
      <Parts parts={w} />
    </p>
  ));
  const title = `${visible(text.place)} ${text.what}`;
  if (isNote)
    return frame(
      title,
      <>
        <pre>{lines(noteText(row.item).detail || plain(text.body))}</pre>
        {reasons}
        {adoption && !isShown(props.message, "note") && <p className="hint">{NOT_ADOPTABLE}</p>}
      </>,
      record,
    );

  const d = row.item;
  const [mine, theirs] = (["mine", "theirs"] as const).map((side) => fullText(d, side));
  const blocked = adoption?.plan.blocked.get(d.id);
  const toggle = (ids: readonly string[], on: boolean, label: string) =>
    adoption && (
      <button type="button" onClick={() => onDone(adoption.toggle(ids, on))}>
        {label}
      </button>
    );
  const on = adoption?.chosen.has(d.id) === true;
  const owner = ownerOf(d);
  const siblings = adoption && owner !== undefined ? adoption.siblings(owner) : [];
  const allOn = siblings.every((id) => adoption?.chosen.has(id));
  /** 両方の値を下に並べるなら、同じことを 2 回書かない */
  const both = d.field !== "sql" && d.op === "change" && (mine ?? theirs) !== undefined;
  return frame(
    title,
    <>
      {!both && (
        <p>
          <Parts parts={text.body.map((p) => (typeof p === "string" ? p : { code: p.code.slice(0, 200) }))} />
        </p>
      )}
      {d.field !== "sql" && (
        <dl className="values">
          {(
            [
              [sides[0], mine],
              [sides[1], theirs],
            ] as const
          ).map(([side, value]) => (
            <div key={side}>
              <dt>{side}</dt>
              <dd>{value === undefined ? "なし" : <pre>{lines(value)}</pre>}</dd>
            </div>
          ))}
        </dl>
      )}
      {reasons}
      {d.hidden && <p className="hint">見えていないかもしれないものは、確認済みにできません。</p>}
      {blocked && !isShown(props.message, blocked) && (
        <p className="hint">{describeRefusal(blocked, report)}</p>
      )}
      <PairPicker {...props} item={d} />
    </>,
    <>
      {!blocked && toggle([d.id], !on, on ? "取り入れるものから外す" : "取り入れるものに選ぶ")}
      {siblings.length > 1 &&
        toggle(
          siblings,
          !allOn,
          allOn ? `ここの ${siblings.length} 件をすべて外す` : `ここの ${siblings.length} 件をすべて選ぶ`,
        )}
      {d.field === "sql" && (
        <button type="button" onClick={() => props.onSql(d)}>
          並べて見る
        </button>
      )}
      {d.op === "rename" && isPaired(state, d) && (
        <button
          type="button"
          onClick={() => {
            state.unpair(pairOf(d));
            onDone("改名として扱うのをやめました");
          }}
        >
          改名をやめる
        </button>
      )}
      {record}
    </>,
  );
}

const pairOf = (d: Difference) => ({
  object: d.object as "table" | "view" | "column",
  mine: d.name,
  ...(d.table === undefined ? {} : { table: d.table }),
});
const isPaired = (state: ComparisonState, d: Difference): boolean => {
  const { object, table, mine } = pairOf(d);
  return state.pairings.some((p) => p.object === object && p.table === table && p.mine === mine);
};

/** 片方だけにあるものを、手で改名の組にする */
function PairPicker(props: {
  item: Difference;
  report: Report;
  state: ComparisonState;
  onDone(message: string): void;
}) {
  const { item, report } = props;
  const [other, setOther] = useState("");
  const id = useId();
  const { object, table } = item;
  if (isHistory(report.theirs) || (item.op !== "add" && item.op !== "remove")) return null;
  if (object !== "table" && object !== "view" && object !== "column") return null;
  const opposite = item.op === "add" ? "remove" : "add";
  const names = report.differences
    .filter((d) => d.op === opposite && d.object === object && d.table === table && d.field === undefined)
    .map((d) => d.name);
  if (names.length === 0) return null;
  return (
    <form
      className="picker"
      onSubmit={(e) => {
        e.preventDefault();
        const [mine, theirs] = item.op === "remove" ? [item.name, other] : [other, item.name];
        props.state.pair({ object, mine, theirs, ...(table === undefined ? {} : { table }) });
        props.onDone("改名として比べ直しました");
      }}
    >
      <label htmlFor={id}>
        名前が変わったものなら、{sidesOf(report.theirs)[item.op === "add" ? 0 : 1]}での名前
      </label>
      <select id={id} required value={other} onChange={(e) => setOther(e.target.value)}>
        <option value="">(選ぶ)</option>
        {names.map((n) => (
          <option key={n} value={n}>
            {visible(n)}
          </option>
        ))}
      </select>
      <button type="submit" disabled={other === ""}>
        改名として扱う
      </button>
    </form>
  );
}

function SqlDialog(props: { item: Difference; sides: readonly [string, string]; onClose(): void }) {
  const { item, sides } = props;
  return (
    <Dialog title={`${visible(item.name)} の SELECT 文`} onClose={props.onClose} wide>
      <div className="side-by-side">
        {(["mine", "theirs"] as const).map((side, i) => (
          <section key={side}>
            <h3>{sides[i]}</h3>
            <textarea
              className="sql"
              readOnly
              aria-label={`${sides[i]}の SELECT 文`}
              value={lines(fullText(item, side) ?? "")}
            />
          </section>
        ))}
      </div>
    </Dialog>
  );
}

/** コマンドの --format markdown と同じ文 */
export const copyReport = (report: Report): Promise<void> =>
  navigator.clipboard.writeText(formatReport(report, "markdown"));
