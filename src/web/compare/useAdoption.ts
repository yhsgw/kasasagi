// 取り入れるものの選択を持つ。一覧が変わったら、内容の変わったものを外す。
import { useCallback, useMemo, useState } from "react";
import { type Choice, choose, everything, type Plan, settle, unchoose } from "../../core/compare/choose.ts";
import { type Difference, idFor } from "../../core/compare/diff.ts";
import { contentOf, type Report } from "../../core/compare/evaluate.ts";
import { ownerOf } from "../../core/compare/listing.ts";
import { describeChosen, describeRefusal, type Message } from "./adoption-text.ts";

export interface Adoption {
  plan: Plan;
  /** 取り入れるもの。要るものは、必ずそろっている */
  chosen: ReadonlySet<string>;
  /** 選んだあとで内容が変わったので、外したものの数 */
  outdated: number;
  /** 選ぶか外す。一緒に変わったものか、選べない理由を、知らせにして返す */
  toggle(ids: readonly string[], on: boolean): Message;
  /** 同じテーブルかビューの、選べる違い */
  siblings(owner: string): readonly string[];
  all(): void;
  none(): void;
  reset(): void;
  /** 取り入れたあとに呼ぶ。改名したテーブルの、選ばなかった違いを、新しい名前でも外したままにする */
  adopted(tables: ReadonlyMap<string, string>): void;
}

export function useAdoption(plan: Plan | undefined, report: Report | undefined): Adoption | undefined {
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const settled = useMemo(() => plan && settle(plan, choices), [plan, choices]);
  const siblings = useMemo(() => {
    const found = new Map<string, string[]>();
    for (const d of plan?.differences.values() ?? []) {
      const owner = ownerOf(d);
      if (owner === undefined || plan?.blocked.has(d.id)) continue;
      const list = found.get(owner);
      if (list) list.push(d.id);
      else found.set(owner, [d.id]);
    }
    return found;
  }, [plan]);

  const decide = useCallback(
    (ids: Iterable<string>, isOn: (id: string) => boolean) => {
      if (!plan) return;
      setChoices((old) => {
        const next = new Map(old);
        for (const id of ids) {
          const d = plan.differences.get(id);
          if (d) next.set(id, { on: isOn(id), content: contentOf(d) });
        }
        return next;
      });
    },
    [plan],
  );

  return useMemo(() => {
    if (!plan || !settled || !report) return undefined;
    const { chosen, outdated } = settled;
    return {
      plan,
      chosen,
      outdated: outdated.length,
      siblings: (owner) => siblings.get(owner) ?? [],
      toggle(ids, on) {
        const [only] = ids;
        const blocked = ids.length === 1 && only !== undefined && plan.blocked.get(only);
        if (blocked) return { text: describeRefusal(blocked, report), refusal: blocked };
        const next = on ? choose(plan, chosen, ids) : unchoose(plan, chosen, ids);
        const [more, less] = on ? [next, chosen] : [chosen, next];
        const changed = [...more].filter((id) => !less.has(id));
        decide([...ids, ...changed], () => on);
        const asked = new Set(ids);
        const others = changed
          .filter((id) => !asked.has(id))
          .map((id) => plan.differences.get(id) as Difference);
        return { text: describeChosen(others, on, report) };
      },
      all: () => decide(everything(plan), () => true),
      none: () => decide(new Set([...chosen, ...plan.initial]), () => false),
      reset: () => setChoices(new Map()),
      adopted(tables) {
        if (tables.size === 0) return;
        setChoices((old) => {
          const next = new Map(old);
          for (const d of plan.differences.values()) {
            const item = d.object === "table" || d.object === "view";
            const to = tables.get(item ? d.name : (d.table ?? ""));
            if (to === undefined || chosen.has(d.id)) continue;
            next.set(idFor({ ...d, ...(item ? { name: to } : { table: to }) }), {
              on: false,
              content: contentOf(d),
            });
          }
          return next;
        });
      },
    };
  }, [plan, settled, report, siblings, decide]);
}
