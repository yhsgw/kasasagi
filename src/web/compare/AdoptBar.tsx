// 一覧の下に出す、選んだ違いを取り入れるための欄と、適用の前の確認。
import { useEffect, useRef, useState } from "react";
import { type Adopted, adopt } from "../../core/compare/adopt.ts";
import type { Plan } from "../../core/compare/choose.ts";
import type { Report } from "../../core/compare/evaluate.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { EditError } from "../../core/edit.ts";
import { placeAdded } from "../../core/layout.ts";
import type { Model } from "../../core/model.ts";
import { Dialog } from "../panels/fields.tsx";
import { describeEffect, EFFECTS } from "./adoption-text.ts";
import type { Adoption } from "./useAdoption.ts";

interface Ready {
  plan: Plan;
  chosen: ReadonlySet<string>;
  effects: Adopted["effects"];
}
const CHANGED = "一覧が変わったので、取り入れていません。選んだものを確かめてから、もう一度押してください";

export function AdoptBar(props: {
  howId: string;
  adoption: Adoption;
  report: Report;
  mine: Model;
  /** 読み直しているか、比べ直している。終わるまで、取り入れられない */
  waiting: boolean;
  onAdopt(name: string, change: (model: Model) => Model): string | undefined;
  /** 取り入れた。tables は、改名したテーブルとビュー */
  onDone(tables: ReadonlyMap<string, string>): void;
  /** 取り入れて、確認の画面も閉じた */
  onClosed(): void;
}) {
  const { adoption, report, waiting } = props;
  const { plan, chosen } = adoption;
  const [asking, setAsking] = useState<Ready>();
  const [problem, setProblem] = useState<string>();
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
      setProblem(CHANGED);
      return;
    }
    const from = report.theirs.kind === "database" ? "DB " : "ファイル";
    const refused = props.onAdopt(
      `${from}から ${ids.size} 件を取り入れ`,
      (m) => adopt(plan, m, ids, placeAdded).model,
    );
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
    if (!current) return setProblem(CHANGED);
    try {
      const { effects } = adopt(plan, plan.mine, chosen, placeAdded);
      if (effects.length > 0) setAsking({ plan, chosen, effects });
      else run({ plan, chosen });
    } catch (e) {
      if (!(e instanceof EditError)) throw e;
      setProblem(e.message);
    }
  };

  const { renameCandidates, notCompared } = report;
  return (
    <section className="adopt-bar" aria-label="取り入れる">
      {chosen.size > 0 ? (
        <button type="button" className="primary" disabled={waiting} onClick={start}>
          選んだ {chosen.size} 件を取り入れる
        </button>
      ) : (
        <p>取り入れるものを選んでください。</p>
      )}
      <div>
        <button type="button" onClick={adoption.reset}>
          初めの選択に戻す
        </button>
        <button type="button" onClick={adoption.all}>
          すべて選ぶ
        </button>
        <button type="button" onClick={adoption.none}>
          すべて外す
        </button>
      </div>
      <p className="hint" id={props.howId}>
        印を押すか Space
        キーで、取り入れるものを選びます。モデルだけにあるものと、要確認のものは、初めは選んでいません。
      </p>
      {adoption.outdated > 0 && (
        <p className="problem" role="status">
          選んだあとで内容が変わった {adoption.outdated} 件は、外しました。確かめて、選び直してください。
        </p>
      )}
      {renameCandidates.length > 0 && (
        <p className="hint">
          改名かもしれない {renameCandidates.length} 組は、改名かどうかを決めるまで取り入れません。
        </p>
      )}
      {notCompared.length > 0 && (
        <p className="hint">図にできない定義 {notCompared.length} 件は、取り入れられません。</p>
      )}
      {problem !== undefined && (
        <p className="problem" role="alert">
          {visible(problem)}
        </p>
      )}
      {asking && <EffectsDialog {...asking} onRun={() => run(asking)} onClose={() => setAsking(undefined)} />}
    </section>
  );
}

/** 1 つの種類につき出す件数 */
const SHOWN = 100;

/** 選んだもののほかに起きることと、消えるものを、適用の前に出す */
function EffectsDialog(props: Ready & { onRun(): void; onClose(): void }) {
  const groups = Map.groupBy(props.effects, (e) => e.kind);
  return (
    <Dialog title="取り入れる前の確認" onClose={props.onClose}>
      <p>
        {props.chosen.size} 件を取り入れます。「元に戻す」1
        回で、すべて戻せます。ファイルは、保存するまで変わりません。
      </p>
      <div className="effects">
        {(Object.keys(EFFECTS) as (keyof typeof EFFECTS)[]).map((kind) => {
          const found = groups.get(kind);
          return (
            found && (
              <section key={kind} aria-label={EFFECTS[kind]}>
                <h3>
                  {EFFECTS[kind]} {found.length} 件
                </h3>
                <ul>
                  {found.slice(0, SHOWN).map((e, i) => (
                    <li key={i}>{describeEffect(e)}</li>
                  ))}
                  {found.length > SHOWN && <li>ほか {found.length - SHOWN} 件</li>}
                </ul>
              </section>
            )
          );
        })}
      </div>
      <div className="actions">
        <button type="button" onClick={props.onClose}>
          やめる
        </button>
        <button type="button" className="primary" onClick={props.onRun}>
          取り入れる
        </button>
      </div>
    </Dialog>
  );
}
