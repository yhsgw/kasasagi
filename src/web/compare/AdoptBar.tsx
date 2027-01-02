// 一覧の下に出す、選んだ違いを取り入れるための欄と、適用の前の確認。
import { useEffect, useRef, useState } from "react";
import { type Adopted, adopt } from "../../core/compare/adopt.ts";
import type { Plan } from "../../core/compare/choose.ts";
import type { Report } from "../../core/compare/evaluate.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { EditError } from "../../core/edit.ts";
import { placeAdded } from "../../core/layout.ts";
import type { Model } from "../../core/model.ts";
import { type Message, message, type Text } from "../../i18n/message.ts";
import { Dialog } from "../panels/fields.tsx";
import { useText } from "../text.tsx";
import { describeEffect, EFFECTS, isRevert, wordsOf } from "./adoption-text.ts";
import type { Adoption } from "./useAdoption.ts";

interface Ready {
  plan: Plan;
  chosen: ReadonlySet<string>;
  effects: Adopted["effects"];
}

export function AdoptBar(props: {
  howId: string;
  adoption: Adoption;
  report: Report;
  mine: Model;
  /** 読み直しているか、比べ直している。終わるまで、取り入れられない */
  waiting: boolean;
  onAdopt(
    name: Message,
    done: Message,
    change: (model: Model) => Model,
    adopted: { plan: Plan; ids: ReadonlySet<string> },
  ): Text | undefined;
  /** 足したものを図に置く部品 */
  place?: ((model: Model) => Model) | undefined;
  /** 取り入れた。tables は、改名したテーブルとビュー */
  onDone(tables: ReadonlyMap<string, string>): void;
  /** 取り入れて、確認の画面も閉じた */
  onClosed(): void;
}) {
  const t = useText();
  const { adoption, report, waiting, place = placeAdded } = props;
  const words = wordsOf(report.theirs);
  const changed = message(words.changed);
  const { plan, chosen } = adoption;
  const [asking, setAsking] = useState<Ready>();
  const [problem, setProblem] = useState<Text>();
  const [done, setDone] = useState(0);
  const closed = useRef(props.onClosed);
  closed.current = props.onClosed;
  // 確認の画面が開いている間は、その外へフォーカスを移せないので、閉じたあとで知らせる
  useEffect(() => {
    if (done > 0) closed.current();
  }, [done]);
  const current = !waiting && plan.mine === props.mine;

  const run = ({ plan: seen, chosen: ids }: Omit<Ready, "effects">) => {
    setAsking(undefined);
    // 確かめている間に読み直しが終わるなどして、一覧が変わったら、前の選択を使わない
    if (!current || seen !== plan || ids !== chosen) {
      setProblem(changed);
      return;
    }
    const count = ids.size;
    const [name, done] = isRevert(report.theirs)
      ? [message("revert.name", { count }), message("revert.done", { count })]
      : report.theirs.kind === "database"
        ? [message("apply.fromDatabase", { count }), message("apply.databaseDone", { count })]
        : [message("apply.fromFile", { count }), message("apply.fileDone", { count })];
    const refused = props.onAdopt(name, done, (m) => adopt(plan, m, ids, place).model, { plan, ids });
    setProblem(refused);
    if (refused !== undefined) return;
    const tables = new Map(
      [...ids].flatMap((id): [string, string][] => {
        const d = plan.differences.get(id);
        return d?.op === "rename" && (d.object === "table" || d.object === "view")
          ? [[d.name, String(d.theirs)]]
          : [];
      }),
    );
    adoption.adopted(tables);
    props.onDone(tables);
    setDone((n) => n + 1);
  };
  const start = () => {
    setProblem(undefined);
    if (!current) return setProblem(changed);
    try {
      const { effects } = adopt(plan, plan.mine, chosen, place);
      if (effects.length > 0) setAsking({ plan, chosen, effects });
      else run({ plan, chosen });
    } catch (e) {
      if (!(e instanceof EditError)) throw e;
      setProblem(e.text);
    }
  };

  const { renameCandidates, notCompared } = report;
  return (
    <section className="adopt-bar" aria-label={t(words.label)}>
      {chosen.size > 0 ? (
        <button type="button" className="primary" disabled={waiting} onClick={start}>
          {t(words.chosen, { count: chosen.size })}
        </button>
      ) : (
        <p>{t(words.choose)}</p>
      )}
      <div>
        {!isRevert(report.theirs) && (
          <button type="button" onClick={adoption.reset}>
            {t("apply.reset")}
          </button>
        )}
        <button type="button" onClick={adoption.all}>
          {t("apply.all")}
        </button>
        <button type="button" onClick={adoption.none}>
          {t("apply.none")}
        </button>
      </div>
      <p className="hint" id={props.howId}>
        {t(words.how)}
      </p>
      {adoption.outdated > 0 && (
        <p className="problem" role="status">
          {t("apply.outdated", { count: adoption.outdated })}
        </p>
      )}
      {renameCandidates.length > 0 && (
        <p className="hint">
          {t(words.undecided, {
            count: renameCandidates.length,
          })}
        </p>
      )}
      {notCompared.length > 0 && (
        <p className="hint">{t("apply.notCompared", { count: notCompared.length })}</p>
      )}
      {problem !== undefined && (
        <p className="problem" role="alert">
          {visible(t.say(problem))}
        </p>
      )}
      {asking && (
        <EffectsDialog
          {...asking}
          words={words}
          onRun={() => run(asking)}
          onClose={() => setAsking(undefined)}
        />
      )}
    </section>
  );
}

/** 1 つの種類につき出す件数 */
const SHOWN = 100;

/** 選んだもののほかに起きることと、消えるものを、適用の前に出す */
function EffectsDialog(props: Ready & { words: ReturnType<typeof wordsOf>; onRun(): void; onClose(): void }) {
  const t = useText();
  const { words } = props;
  const groups = Map.groupBy(props.effects, (e) => e.kind);
  return (
    <Dialog title={t(words.confirm)} onClose={props.onClose}>
      <p>{t(words.confirmHint, { count: props.chosen.size })}</p>
      <div className="effects">
        {(Object.keys(EFFECTS) as (keyof typeof EFFECTS)[]).map((kind) => {
          const found = groups.get(kind);
          return (
            found && (
              <section key={kind} aria-label={t(EFFECTS[kind])}>
                <h3>{t("apply.effect", { title: t(EFFECTS[kind]), count: found.length })}</h3>
                <ul>
                  {found.slice(0, SHOWN).map((e, i) => (
                    <li key={i}>{describeEffect(e, t)}</li>
                  ))}
                  {found.length > SHOWN && <li>{t("common.more", { count: found.length - SHOWN })}</li>}
                </ul>
              </section>
            )
          );
        })}
      </div>
      <div className="actions">
        <button type="button" onClick={props.onClose}>
          {t("apply.cancel")}
        </button>
        <button type="button" className="primary" onClick={props.onRun}>
          {t(words.label)}
        </button>
      </div>
    </Dialog>
  );
}
