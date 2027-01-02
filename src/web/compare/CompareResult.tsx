// 比べた結果の一覧と、選んだ 1 件の詳しい内容。比べる欄と、衝突の画面の両方で使う。
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Difference } from "../../core/compare/diff.ts";
import { canReview, type Ignored, isHistory, isPast, type Report } from "../../core/compare/evaluate.ts";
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
  partialText,
  sidesOf,
} from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { itemsOf, type Model } from "../../core/model.ts";
import type { Language } from "../../i18n/languages.ts";
import { type Code, type Key, message as say, type Text, type Translator } from "../../i18n/message.ts";
import { Dialog } from "../panels/fields.tsx";
import { Rich, useText } from "../text.tsx";
import { describeRefusal, isRevert, isShown, type Reply, wordsOf } from "./adoption-text.ts";
import { type ListRow, RowList } from "./RowList.tsx";
import type { Adoption } from "./useAdoption.ts";
import type { ComparisonState } from "./useComparison.ts";

type Shown = Row & ListRow;
const NOTHING: Reply = {};

/** 値を、見えない文字も見える形にして 1 行で書く */
const plain = (t: Translator, text: Text | Code): string => visible(t.say(text));
/** 改行だけを残す */
const lines = (text: string): string => text.split("\n").map(visible).join("\n");

/** 地の文と値を分けて出す。max は、値の長さの上限 */
function Parts({ text, max }: { text: Text | Code; max?: number }) {
  const parts = useText().parts(text);
  return parts.map((p, i) =>
    typeof p === "string" ? p : <code key={i}>{visible(p.code.slice(0, max))}</code>,
  );
}

const SIGNS = { add: "+", remove: "−", change: "~", rename: "→" } as const;

/** 印と、その読み方 */
function signOf(d: Difference, past: boolean): [sign: string, name: Key & `compare.kind.${string}`] {
  if (d.certainty === "review") return ["!", "compare.kind.review"];
  if (d.certainty === "unreadable") return ["?", "compare.kind.unreadable"];
  // 前の内容にだけあるものは、消したもの
  if (past && d.op === "add") return [SIGNS.remove, "compare.kind.removed"];
  if (past && d.op === "remove") return [SIGNS.add, "compare.kind.added"];
  // 向きの分かる矢印は、前の内容から変えた名前だけに使う
  if (!past && d.op === "rename") return ["↔", "compare.kind.renamed"];
  return [SIGNS[d.op], d.op === "rename" ? "compare.kind.renamed" : "compare.kind.different"];
}

export function CompareResult(props: {
  report: Report;
  state: ComparisonState;
  mine: Model;
  ignore: readonly Ignored[];
  /** 省くと、いつもすべてを出す */
  onIgnore?: (ignore: readonly Ignored[]) => void;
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
  const t = useText();
  const { report, mine, ignore, adoption } = props;
  const words = wordsOf(report.theirs);
  const [showsReviewed, setShowsReviewed] = useState(false);
  const [chosen, setChosen] = useState<{ key: string; at: number }>();
  const [message, setMessage] = useState<Reply>(NOTHING);
  const [sql, setSql] = useState<Difference>();
  const box = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLDivElement>(null);
  /** 一覧をマウスで押したときの、一覧の見えている位置 */
  const pressed = useRef<number>(undefined);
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

  // 欄を下へスクロールしているときに、下の説明が短い行を押すと、欄の中身も短くなって、一覧がマウスの下でずれる。
  // 続けて押すと別の行に当たるので、足りない分だけ下を空けて、一覧を動かさない。ほかの操作では、空けた分をなくす
  // biome-ignore lint/correctness/useExhaustiveDependencies: 下の説明か知らせが変わったときに動かす
  useLayoutEffect(() => {
    const [element, list, before] = [result.current, box.current, pressed.current];
    pressed.current = undefined;
    element?.style.setProperty("--held", "0px");
    if (!element?.parentElement || !list || before === undefined) return;
    const moved = list.getBoundingClientRect().top - before;
    if (moved <= 0) return;
    element.style.setProperty("--held", `${moved}px`);
    element.parentElement.scrollTop += moved;
  }, [chosen, message, row?.key]);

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
  const done = (reply: Reply) => {
    if (row) setChosen({ key: row.key, at });
    setMessage(reply);
    box.current?.focus({ preventScroll: true });
  };

  /** 取り入れるものに選ぶか、外す。取り入れられないものなら、理由を出す */
  const choose = (i: number) => {
    const r = rows[i];
    if (!adoption || !r || r.heading) return;
    // 印を押したときも、行を選んだときと同じように、図で見せる
    if (chosen?.key !== r.key) move(i);
    if (r.type === "difference") setMessage(adoption.toggle([r.item.id], !adoption.chosen.has(r.item.id)));
    else if (r.type === "note") setMessage({ text: say("refusal.note"), refusal: "note" });
    else if (r.type === "candidate") setMessage({ text: say("apply.decideFirst") });
  };
  const checkedOf = (r: Shown): boolean | undefined =>
    !adoption || r.type !== "difference" || adoption.plan.blocked.has(r.item.id)
      ? undefined
      : adoption.chosen.has(r.item.id);

  const drawRow = (r: Shown) => {
    if (r.type === "head") {
      const logical = r.name === undefined ? undefined : labels.get(r.name);
      return {
        label: t.say(r.title),
        content: (
          <>
            <b>{plain(t, r.title)}</b>
            {logical !== undefined && <small>{visible(logical)}</small>}
            <small className="count">{r.count}</small>
          </>
        ),
      };
    }
    if (r.type === "unused")
      return {
        label: t("compare.unusedReview", { id: visible(r.id) }),
        content: <span>{visible(r.id)}</span>,
      };
    if (r.type === "candidate") {
      const { object, table, mine, theirs } = r.candidate;
      const text = t(object === "table" ? "compare.sameTable" : "compare.sameColumn", { mine, theirs });
      return {
        label: t("compare.possibleRename", { what: visible(table ? `${table}. ${text}` : text) }),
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
      r.type === "note"
        ? ([t("compare.sign.notCompared"), "compare.kind.notCompared"] as const)
        : signOf(r.item, isPast(report.theirs));
    const { place, what, body } =
      r.type === "note" ? describeNote(r.item, report) : describeDifference(r.item, report);
    // テーブルの名前は見出しにあるので、画面ではカラムなどの名前だけを出す
    const short = r.type === "difference" && r.item.table !== undefined ? r.item.name : "";
    const shown = r.type === "note" ? t.say(place) : short;
    const checked = checkedOf(r);
    const reads = say("compare.row", {
      kind: say(name),
      place: visible(t.say(place)),
      what,
      body: plain(t, body),
    });
    const read = r.reviewed ? say("compare.reviewedRow", { row: reads }) : reads;
    return {
      label: t.say(adoption && checked === undefined ? say(words.lockedRow, { row: read }) : read),
      ...(checked === undefined ? {} : { checked }),
      className: r.reviewed ? "reviewed" : r.type === "note" ? "note" : r.item.certainty,
      content: (
        <>
          <i>{r.reviewed ? "✓" : sign}</i>
          <span>
            {shown !== "" && <b>{visible(shown)} </b>}
            {t.say(what)}: <Parts text={body} />
          </span>
        </>
      ),
    };
  };

  const counts = countsOf(report);
  const ignored = (group: Ignored) => report.ignored[group];
  const toggle = (group: Ignored, label: Key & `compare.show.${Ignored}`) => (
    <label>
      <input
        type="checkbox"
        checked={!ignore.includes(group)}
        onChange={(e) =>
          props.onIgnore?.(e.target.checked ? ignore.filter((g) => g !== group) : [...ignore, group])
        }
      />
      {t(label)}
      {ignored(group) !== undefined && <small>{t("compare.notShown", { count: ignored(group) ?? 0 })}</small>}
    </label>
  );
  const notices = [
    ...report.information.map((n) => {
      const { kind, name, detail } = noteText(n);
      return [t.say(kind), visible(t.say(name)), visible(t.say(detail))].filter((x) => x !== "").join(" ");
    }),
    // 前に確認した内容との違いでは、ほかで動いたものだけを、呼んだ側が出す
    ...(report.moved > 0 && !isRevert(report.theirs) ? [t("compare.moved", { count: report.moved })] : []),
  ];
  const quiet = headline(report);
  return (
    <div className="compare-result" ref={result}>
      <div className="summary">
        <ul className="counts" aria-label={t("compare.counts")}>
          <li>{t("compare.count.different", { count: counts.sure })}</li>
          {!isHistory(report.theirs) && <li>{t("compare.count.renames", { count: counts.candidates })}</li>}
          <li>{t("compare.count.review", { count: counts.review })}</li>
          {counts.unreadable > 0 && <li>{t("compare.count.unreadable", { count: counts.unreadable })}</li>}
          <li>{t("compare.count.notCompared", { count: counts.notCompared })}</li>
        </ul>
        {quiet !== undefined && <p className="headline">{t.say(quiet)}</p>}
        {report.theirs.partial && <p className="problem">{t.say(partialText)}</p>}
        {notCompared(report.theirs, report.information).map((text) => (
          <p className="hint" key={text.key}>
            {t("common.sentence", { sentence: text })}
          </p>
        ))}
        {notices.length > 0 && (
          <details open={notices.length <= 3}>
            <summary>{t("compare.notices", { count: notices.length })}</summary>
            <ul>
              {notices.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </details>
        )}
        {props.onIgnore && (
          <fieldset className="choices" aria-label={t("compare.shown")}>
            {toggle("definition", "compare.show.definition")}
            {toggle("description", "compare.show.description")}
            {toggle("order", "compare.show.order")}
            {report.reviewed.length + report.unusedReviews.length > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={showsReviewed}
                  onChange={(e) => setShowsReviewed(e.target.checked)}
                />
                {t("compare.show.reviewed", { count: report.reviewed.length })}
                {report.unusedReviews.length > 0 && (
                  <small>{t("compare.unused", { count: report.unusedReviews.length })}</small>
                )}
              </label>
            )}
          </fieldset>
        )}
      </div>
      {rows.length > 0 && (
        <RowList
          rows={rows}
          at={at}
          onMove={move}
          onOpen={go}
          onToggle={adoption && choose}
          onPress={() => {
            pressed.current = box.current?.getBoundingClientRect().top;
            // 何も変わらなかったら、次の操作に持ち越さない
            requestAnimationFrame(() => {
              pressed.current = undefined;
            });
          }}
          describedBy={adoption && `${id}-how`}
          label={t("compare.list")}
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
        {message.text && t.say(message.text)}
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
  message: Reply;
  onSql(d: Difference): void;
  onDone(reply: Reply): void;
}) {
  const t = useText();
  const { row, report, state, adoption, onDone } = props;
  const [busy, setBusy] = useState(false);
  const sides = sidesOf(report.theirs);

  const act = (label: string, run: () => Promise<boolean>, text: Text) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void run().then((ok) => {
          setBusy(false);
          if (ok) onDone({ text });
        });
      }}
    >
      {label}
    </button>
  );
  const show = props.target && (
    <button type="button" onClick={props.target}>
      {t("compare.showInDiagram")}
    </button>
  );
  const frame = (title: string, body: ReactNode, buttons: ReactNode) => (
    <section className="detail" aria-label={t("compare.chosen")}>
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
      <p>{t("compare.noMatch")}</p>,
      state.canRecord && act(t("compare.forget"), () => state.forget(row.id), say("compare.forgotten")),
    );
  if (row.type === "candidate") {
    const { candidate: c } = row;
    return frame(
      visible(c.table === undefined ? c.mine : t("compare.columnsOf", { table: c.table })),
      <p>
        <Rich
          text={c.object === "table" ? "compare.askSameTable" : "compare.askSameColumn"}
          mine={<code>{visible(c.mine)}</code>}
          theirs={<code>{visible(c.theirs)}</code>}
          reasons={t.list(describeReasons(c).map((r) => t.say(r)))}
        />
      </p>,
      <>
        <button
          type="button"
          onClick={() => {
            state.pair(c);
            onDone({ text: say("compare.paired") });
          }}
        >
          {t("compare.pair")}
        </button>
        <button
          type="button"
          onClick={() => {
            state.dismiss(candidateKey(c));
            onDone({ text: say("compare.dismissed") });
          }}
        >
          {t("compare.dismiss")}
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
      ? act(t("compare.unreview"), () => state.forget(item.id), say("compare.unreviewed"))
      : act(
          t("compare.review"),
          () => state.review(item),
          say("compare.reviewed", { file: report.reviewedFile }),
        ));
  const reasons = text.why.map((w, i) => (
    <p className="hint" key={i}>
      <Parts text={w} />
    </p>
  ));
  const title = `${visible(t.say(text.place))} ${t.say(text.what)}`;
  if (isNote)
    return frame(
      title,
      <>
        <pre>{lines(t.say(noteText(row.item).detail) || plain(t, text.body))}</pre>
        {reasons}
        {adoption && !isShown(props.message, "note") && <p className="hint">{t("refusal.note")}</p>}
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
          <Parts text={text.body} max={200} />
        </p>
      )}
      {d.field !== "sql" && (
        <dl className="values">
          {(
            [
              ["mine", mine],
              ["theirs", theirs],
            ] as const
          ).map(([side, value]) => (
            <div key={side}>
              <dt>{t.say(sides[side])}</dt>
              <dd>{value === undefined ? t("common.none") : <pre>{lines(t.say(value))}</pre>}</dd>
            </div>
          ))}
        </dl>
      )}
      {reasons}
      {d.hidden && <p className="hint">{t("compare.cannotReview")}</p>}
      {blocked && !isShown(props.message, blocked) && (
        <p className="hint">{t.say(describeRefusal(blocked, report))}</p>
      )}
      <PairPicker {...props} item={d} />
    </>,
    <>
      {!blocked && toggle([d.id], !on, t(wordsOf(report.theirs)[on ? "clear" : "select"]))}
      {siblings.length > 1 &&
        toggle(
          siblings,
          !allOn,
          t(allOn ? "apply.clearHere" : "apply.selectHere", { count: siblings.length }),
        )}
      {d.field === "sql" && (
        <button type="button" onClick={() => props.onSql(d)}>
          {t("compare.sideBySide")}
        </button>
      )}
      {d.op === "rename" && isPaired(state, d) && (
        <button
          type="button"
          onClick={() => {
            state.unpair(pairOf(d));
            onDone({ text: say("compare.unpaired") });
          }}
        >
          {t("compare.unpair")}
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
  onDone(reply: Reply): void;
}) {
  const t = useText();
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
        props.onDone({ text: say("compare.paired") });
      }}
    >
      <label htmlFor={id}>
        {t("compare.otherName", { side: sidesOf(report.theirs)[item.op === "add" ? "mine" : "theirs"] })}
      </label>
      <select id={id} required value={other} onChange={(e) => setOther(e.target.value)}>
        <option value="">{t("compare.pick")}</option>
        {names.map((n) => (
          <option key={n} value={n}>
            {visible(n)}
          </option>
        ))}
      </select>
      <button type="submit" disabled={other === ""}>
        {t("compare.pair")}
      </button>
    </form>
  );
}

function SqlDialog(props: { item: Difference; sides: ReturnType<typeof sidesOf>; onClose(): void }) {
  const t = useText();
  const { item, sides } = props;
  return (
    <Dialog title={t("compare.sqlOf", { name: visible(item.name) })} onClose={props.onClose} wide>
      <div className="side-by-side">
        {(["mine", "theirs"] as const).map((side) => (
          <section key={side}>
            <h3>{t.say(sides[side])}</h3>
            <textarea
              className="sql"
              readOnly
              aria-label={t("compare.sqlOn", { side: sides[side] })}
              value={lines(t.say(fullText(item, side) ?? ""))}
            />
          </section>
        ))}
      </div>
    </Dialog>
  );
}

/** コマンドの --format markdown と同じ文 */
export const copyReport = (report: Report, language: Language): Promise<void> =>
  navigator.clipboard.writeText(formatReport(report, "markdown", language));
