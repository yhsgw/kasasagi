// 「モデルを開く」の中身。フォルダを 1 段ずつ見せ、モデルを選ぶか、名前を付けて作ってもらう。
// 起動の直後の画面、「開く」、「別名で保存」で使う。
import { type MouseEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { visible } from "../../core/compare/safe-text.ts";
import { message, type Text } from "../../i18n/message.ts";
import { ApiError, browse, type Listed, type Start } from "../api.ts";
import { refreshTabs, urlOf, useOpenModels } from "../tabs.ts";
import { Rich, reasonOf, useText } from "../text.tsx";

export function ModelPicker(props: {
  start: Start;
  /** 初めに中を見せるフォルダ。開けなければ、起動のときに渡したもの */
  from: string | null;
  /** このタブで開いているモデル */
  current?: string;
  /** 選んだときの処理。なければ、リンクのとおり、このタブで開く */
  onPick?(id: string): void;
  /** 名前を付けて作る。別名で保存するときは、選ぶためのものは出さず、今ある名前として見せる */
  naming: Naming & { saving?: boolean };
  /** 最近使ったファイルなど、一覧の前に出すもの */
  children?: ReactNode;
}) {
  const t = useText();
  const { start, from, current, naming } = props;
  const [listed, setListed] = useState<Listed>();
  const [problem, setProblem] = useState<Text>();
  /** 次に一覧を出したときに、フォーカスを置くもの */
  const target = useRef<string>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const openModels = useOpenModels();
  const latest = useRef(0);

  const load = useCallback(async (place: string, next?: { focus?: string; instead?: string | null }) => {
    const turn = ++latest.current;
    try {
      const found = await browse(place);
      if (turn !== latest.current) return;
      target.current = next?.focus ?? "";
      setListed(found);
      setProblem(undefined);
    } catch (e) {
      if (turn !== latest.current) return;
      if (e instanceof ApiError && e.code === "place" && next?.instead) return load(next.instead);
      setProblem(reasonOf(e));
    }
  }, []);

  useEffect(() => {
    refreshTabs();
    if (from !== null)
      void load(from, { focus: current ?? "", instead: from === start.folder ? null : start.folder });
    else list.current?.querySelector<HTMLElement>("[data-item], .naming input")?.focus();
  }, [from, current, start.folder, load]);

  const first = useRef(true);
  // 選んでいたもの、最初のもの、上のフォルダ、見出しの順に、あるものへフォーカスを置く。キーの操作を続けられるように、外には出さない
  useEffect(() => {
    if (!listed || target.current === undefined) return;
    const area = list.current;
    const initial = first.current;
    first.current = false;
    // 名前を付けるために開いたか、選ぶものがなければ、名前の欄から始める
    const name = area?.querySelector<HTMLInputElement>(".naming input");
    if (initial && name && (naming.saving || !area?.querySelector("[data-item]"))) {
      name.focus();
      name.select();
      target.current = undefined;
      return;
    }
    const wanted = target.current === "" ? null : `[data-item="${CSS.escape(target.current)}"]`;
    const found =
      (wanted && area?.querySelector<HTMLElement>(`.places ${wanted}`)) ||
      area?.querySelector<HTMLElement>(".places [data-item]") ||
      area?.querySelector<HTMLElement>(".place button") ||
      area?.querySelector<HTMLElement>(".place h3");
    found?.focus();
    target.current = undefined;
  }, [listed, naming.saving]);

  const up = () => {
    if (listed?.parent) void load(listed.parent, { focus: listed.place });
  };
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];

  const folder = (place: string, name: string) => (
    <button type="button" data-item={place} onClick={() => void load(place)}>
      <span>
        <bdi>{visible(name)}</bdi>/
      </span>
    </button>
  );
  const model = (id: string, name: string, isNew = false) => {
    const note = [
      isNew && message("open.isNew"),
      id === current ? message("open.thisTab") : openModels.has(id) && message("open.otherTab"),
    ].filter((x) => x !== false);
    if (naming.saving)
      return (
        <span className="taken">
          <bdi>{visible(name)}</bdi>
        </span>
      );
    return (
      <a
        href={urlOf(id)}
        data-item={id}
        aria-current={id === current ? "page" : undefined}
        onClick={(e: MouseEvent) => {
          // Ctrl などを押しながらなら、ブラウザに任せる
          if (!props.onPick || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          props.onPick(id);
        }}
      >
        <bdi>{visible(name)}</bdi>
        {note.length > 0 && <small>{t.list(note.map(t.say))}</small>}
      </a>
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 中の項目のキーの操作を、まとめて受ける
    <div
      className="picker"
      ref={list}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
        if (e.target instanceof HTMLInputElement) return;
        const all = items();
        const at = all.indexOf(e.target as HTMLElement);
        const to = {
          ArrowDown: Math.min(at + 1, all.length - 1),
          ArrowUp: Math.max(at - 1, 0),
          Home: 0,
          End: all.length - 1,
        }[e.key];
        if (to !== undefined) all[to]?.focus();
        else if (e.key === "Backspace") up();
        else return;
        e.preventDefault();
      }}
    >
      {props.children}
      {start.given.length > 0 && !naming.saving && (
        <section aria-label={t("open.given")}>
          <h3>{t("open.given")}</h3>
          <ul>
            {start.given.map((g) => (
              <li key={g.place}>
                {g.kind === "folder" ? folder(g.place, g.label) : model(g.id, g.label, g.isNew)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {problem && (
        <p className="problem" role="alert">
          {t.say(problem)}
        </p>
      )}
      {listed && (
        <section className="places" aria-label={t("open.folder")}>
          <div className="place">
            <h3 tabIndex={-1}>
              <bdi>{visible(listed.label)}</bdi>
            </h3>
            {listed.parent !== null && (
              <button type="button" title={t("open.parentHint")} onClick={up}>
                {t("open.parent")}
              </button>
            )}
          </div>
          <p className="hint" role="status">
            {t(listed.more ? "open.countsMore" : "open.counts", {
              folders: listed.folders.length,
              models: listed.models.length,
            })}
          </p>
          <ul>
            {listed.folders.map((f) => (
              <li key={`${f.name}/`}>{folder(f.place, f.name)}</li>
            ))}
            {listed.models.map((m) => (
              <li key={m.name}>{model(m.id, m.name)}</li>
            ))}
          </ul>
          {listed.models.length === 0 && <p className="hint">{t("open.noModels")}</p>}
          {listed.writable ? (
            <NameForm {...naming} folder={listed.place} />
          ) : (
            <p className="hint">{t("open.notWritable")}</p>
          )}
        </section>
      )}
      {start.container && (
        <p className="hint">
          <Rich text="open.otherFolder" command={<code>{t("open.command")}</code>} />
        </p>
      )}
    </div>
  );
}

export interface Naming {
  label: string;
  button: string;
  initial?: string;
  /** 使えない名前などで断られたら、理由を投げる */
  onName(folder: string, name: string): Promise<void>;
}

/** フォルダを移っても、打った名前は残る */
function NameForm(props: Naming & { folder: string }) {
  const t = useText();
  const [name, setName] = useState(props.initial ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Text>();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  // 断られた理由は、そのフォルダと名前だけのもの
  // biome-ignore lint/correctness/useExhaustiveDependencies: フォルダが変わったときに消す
  useEffect(() => setProblem(undefined), [props.folder]);
  return (
    <form
      className="naming"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setProblem(undefined);
        props
          .onName(props.folder, name)
          .catch((e) => {
            setProblem(reasonOf(e));
            field.current?.focus();
          })
          .finally(() => setBusy(false));
      }}
    >
      <label htmlFor={`${id}-name`}>{props.label}</label>
      <div>
        <input
          id={`${id}-name`}
          ref={field}
          type="text"
          spellCheck={false}
          autoComplete="off"
          value={name}
          aria-invalid={problem !== undefined}
          aria-describedby={problem === undefined ? undefined : `${id}-problem`}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(undefined);
          }}
        />
        <span>.kasasagi.json</span>
        <button type="submit" disabled={busy}>
          {props.button}
        </button>
      </div>
      {problem !== undefined && (
        <p className="problem" role="alert" id={`${id}-problem`}>
          {visible(t.say(problem))}
        </p>
      )}
    </form>
  );
}
