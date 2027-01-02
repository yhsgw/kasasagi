import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Change, countItems } from "../core/changes.ts";
import type { Mark } from "../core/compare/listing.ts";
import { visible } from "../core/compare/safe-text.ts";
import { dialectOf } from "../core/dialects/index.ts";
import {
  addTable,
  addView,
  deleteItem,
  deleteRelation,
  moveTables,
  renameTable,
  updateTable,
} from "../core/edit.ts";
import type { Detail, NameMode } from "../core/geometry.ts";
import { align, arrange, placeAdded, placeNew } from "../core/layout.ts";
import { type Item, itemsOf, type Model, own, type Position, relationKey } from "../core/model.ts";
import { notImportedPathOf, UNREAD } from "../core/not-imported.ts";
import type { Remaining } from "../core/outside.ts";
import { type Message, message, sentences, type Text } from "../i18n/message.ts";
import { loadRecord } from "./api.ts";
import { CompareDialog } from "./compare/CompareDialog.tsx";
import { ComparePanel } from "./compare/ComparePanel.tsx";
import { ConflictDialog } from "./compare/ConflictDialog.tsx";
import { OutsideReview } from "./compare/OutsideReview.tsx";
import type { Source } from "./compare/source.ts";
import { UnsavedDialog } from "./compare/UnsavedDialog.tsx";
import { Diagram, type DiagramHandle } from "./diagram/Diagram.tsx";
import { baseName } from "./image.ts";
import { guardNativeUndo, isUnfinished } from "./nativeUndo.ts";
import { ConvertDialog } from "./panels/ConvertDialog.tsx";
import { DatabaseDialog } from "./panels/DatabaseDialog.tsx";
import { DdlDialog } from "./panels/DdlDialog.tsx";
import { EditorDock } from "./panels/EditorDock.tsx";
import { ExportDialog } from "./panels/ExportDialog.tsx";
import { FileMenu } from "./panels/FileMenu.tsx";
import { ImportDialog } from "./panels/ImportDialog.tsx";
import { KeysDialog } from "./panels/KeysDialog.tsx";
import { OpenDialog } from "./panels/OpenDialog.tsx";
import { OpenFailure } from "./panels/OpenFailure.tsx";
import { OutsideBar } from "./panels/OutsideBar.tsx";
import { RelationDialog } from "./panels/RelationDialog.tsx";
import { RelationEditor } from "./panels/RelationEditor.tsx";
import { SaveAsDialog } from "./panels/SaveAsDialog.tsx";
import { SearchDialog } from "./panels/SearchDialog.tsx";
import { SettingsDialog } from "./panels/SettingsDialog.tsx";
import { Sidebar } from "./panels/Sidebar.tsx";
import { TableEditor } from "./panels/TableEditor.tsx";
import { ViewEditor } from "./panels/ViewEditor.tsx";
import { recordImport } from "./record-change.ts";
import { NOTHING, type Selection } from "./selection.ts";
import { useAnnounce, useOpenModels } from "./tabs.ts";
import { LanguageSelect, useText } from "./text.tsx";
import { hasRejected } from "./unsettled.ts";
import { isTyping, type Taken, useDocument } from "./useDocument.ts";
import { useViewSettings } from "./viewSettings.ts";

type Popup =
  | { type: "menu" }
  | { type: "open"; blocked?: string | undefined }
  | { type: "saveAs"; draft?: { model: Model; name: string } }
  | { type: "database" }
  | { type: "settings" }
  | { type: "convert" }
  | { type: "ddl" }
  | { type: "import" }
  | { type: "compare"; initial: Source["kind"] }
  | { type: "search" }
  | { type: "keys" }
  | { type: "export" }
  | { type: "relation"; parent: string; child: string };

const ALIGN = [
  ["left", "app.align.left"],
  ["top", "app.align.top"],
  ["even", "app.align.even"],
] as const;

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function App({ id }: { id: string }) {
  const t = useText();
  const document = useDocument(id);
  const { doc, apply, attempt, remove, save, dirty, saving, notice } = document;
  const [settings, change] = useViewSettings();
  const { mode, detail } = settings;
  const [selection, setSelection] = useState<Selection>(NOTHING);
  /** 編集欄を開いているか。ドラッグで選んだだけでは開かない */
  const [opened, setOpened] = useState(false);
  const [popup, setPopup] = useState<Popup>();
  /** 編集欄の最初の欄へ、フォーカスを移すところか */
  const [entering, setEntering] = useState(false);
  const diagram = useRef<DiagramHandle>(null);
  const fileButton = useRef<HTMLButtonElement>(null);
  const menuWasOpen = useRef(false);
  const editors = useEditorKeys();
  const visits = useVisits();
  /** 探して選んだカラム。図で強調し、Enter でその行の入力に移る */
  const [spot, setSpot] = useState<{ table: string; column: string }>();

  /** 比べている相手。閉じると消え、接続情報も残らない */
  const [comparing, setComparing] = useState<{ id: number; source: Source }>();
  /** 比べて違いのあったテーブルとビューに付ける印 */
  const [marks, setMarks] = useState<ReadonlyMap<string, Mark>>();
  /** 確認していないほかの変更の一覧を開いているか。開いている間は、比べる欄を隠す */
  const [reviewing, setReviewing] = useState(false);
  const [uncheckedMarks, setUncheckedMarks] = useState<ReadonlyMap<string, Mark>>();

  useAnnounce(doc?.id);
  const elsewhere = useOpenModels().has(doc?.id ?? "");

  const model = doc?.history.present;
  /** 図に出すもの。ビューを隠していても、モデルには残っている */
  const shown = useMemo(
    () => (!model || settings.views || model.views.length === 0 ? model : { ...model, views: [] }),
    [model, settings.views],
  );
  /** 隠しているビューを選ぶときは、図に出す */
  const uncover = useCallback(
    (name: string) => {
      if (!settings.views && model?.views.some((v) => v.name === name)) change({ views: true });
    },
    [settings.views, model, change],
  );
  const table =
    selection.tables.length === 1 ? model?.tables.find((t) => t.name === selection.tables[0]) : undefined;
  const view =
    selection.tables.length === 1 ? model?.views.find((v) => v.name === selection.tables[0]) : undefined;
  const relation = model?.relations.find((r) => relationKey(r) === selection.relation);

  /** ほかの変更を反映したら、なくなったものを選択から外す。残すと、次に選んだものと 2 つ選んだことになる */
  const [arrived, setArrived] = useState(doc?.arrived);
  if (arrived !== doc?.arrived) {
    setArrived(doc?.arrived);
    if (doc?.arrived && model) {
      const names = new Set(itemsOf(model).map((t) => t.name));
      const gone = selection.tables.some((name) => !names.has(name));
      if (gone || (selection.relation !== undefined && !relation))
        setSelection({
          tables: selection.tables.filter((name) => names.has(name)),
          relation: relation && selection.relation,
        });
    }
  }

  if (opened && selection.tables.length === 0 && selection.relation === undefined) setOpened(false);

  /** すべて戻すか確認して、一覧に出すものがなくなったら閉じる。次の変更では、また知らせから始める */
  const nothingLeft = reviewing && document.unchecked === undefined;
  useEffect(() => {
    if (!nothingLeft) return;
    setReviewing(false);
    diagram.current?.focus();
  }, [nothingLeft]);

  /** 選んで編集欄を開く。テーブルが見えていなければ、見える位置まで図を動かす */
  const open = useCallback(
    (target: { table: string } | { relation: string }) => {
      setOpened(true);
      if ("relation" in target) setSelection({ tables: [], relation: target.relation });
      else {
        setSelection({ tables: [target.table], relation: undefined });
        uncover(target.table);
        diagram.current?.show(target.table);
        visits.add(target.table);
      }
    },
    [visits.add, uncover],
  );

  /** 図の中央に出し、フォーカスを図に置く。編集欄は、開いていれば中身だけが変わる */
  const go = useCallback(
    (name: string, column?: string) => {
      uncover(name);
      setSelection({ tables: [name], relation: undefined });
      setSpot(column === undefined ? undefined : { table: name, column });
      diagram.current?.go(name, column);
    },
    [uncover],
  );
  /** 図で選んで見せる。フォーカスは、使っている欄に残す */
  const point = useCallback(
    (name: string, column?: string) => {
      uncover(name);
      setSelection({ tables: [name], relation: undefined });
      setSpot(column === undefined ? undefined : { table: name, column });
      diagram.current?.show(name);
    },
    [uncover],
  );
  const visit = useCallback(
    (name: string, column?: string) => {
      visits.add(name);
      go(name, column);
    },
    [visits.add, go],
  );
  const travelVisits = useCallback(
    (by: -1 | 1) => {
      const name = visits.move(by, model ? itemsOf(model).map((t) => t.name) : []);
      if (name !== undefined) go(name);
    },
    [visits.move, go, model],
  );

  const removeSelected = useCallback(() => {
    const { tables, relation } = selection;
    if (relation !== undefined) apply((m) => deleteRelation(m, relation));
    else if (model && tables.length > 0) {
      const items = itemsOf(model).filter((t) => tables.includes(t.name));
      const what = items.length === 1 ? (items[0] as Item).name : countItems(items);
      remove(message("file.deleted", { what }), (m) => items.map((t) => t.name).reduce(deleteItem, m));
    }
    setSelection(NOTHING);
    diagram.current?.focus();
  }, [apply, remove, selection, model]);

  /** 元に戻したところ、やり直したところを選んで見せる */
  const { undo, redo } = document;
  const travel = useCallback(
    (change: Change | undefined) => {
      if (!change) return;
      const { tables, relations } = change;
      const relation = relations.length === 1 ? relations[0] : undefined;
      // 並べ直しなど、多くのテーブルが変わったときは、選んでいたものをそのままにする
      if (tables.length === 1 || relation !== undefined) {
        if (tables[0] !== undefined) uncover(tables[0]);
        setSelection({ tables, relation });
      }
      diagram.current?.showChange(change);
    },
    [uncover],
  );

  const asking = document.leftovers !== undefined;
  const wasAsking = useRef(false);
  useEffect(() => {
    // 図のキーを、すぐに使えるようにする
    if (wasAsking.current && !asking) diagram.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const undecided = doc?.undecided === true && !asking;
  useEffect(() => {
    if (undecided) setPopup({ type: "database" });
    // 選ぶ前に、ほかで作られたファイルを開いたとき
    else setPopup((p) => (p?.type === "database" ? undefined : p));
  }, [undecided]);
  const appeared = doc?.appeared === true;
  useEffect(() => {
    if (appeared) diagram.current?.showImported();
  }, [appeared]);

  useEffect(() => {
    if (!entering) return;
    setEntering(false);
    const row = spot && `tr[data-column="${CSS.escape(spot.column)}"] [data-cell="name"]`;
    const field =
      (row && window.document.querySelector<HTMLInputElement>(row)) ||
      window.document.querySelector<HTMLInputElement>(".editor input");
    field?.focus();
    field?.select();
  }, [entering, spot]);

  useEffect(() => {
    window.addEventListener("beforeinput", guardNativeUndo, true);
    return () => window.removeEventListener("beforeinput", guardNativeUndo, true);
  }, []);

  const onMove = useCallback(
    (positions: Record<string, Position>) =>
      apply((m) => {
        const changed = Object.entries(positions).some(([name, p]) => {
          const old = own(m.layout, name);
          return old?.x !== Math.round(p.x) || old.y !== Math.round(p.y);
        });
        return changed ? moveTables(m, positions) : m;
      }),
    [apply],
  );

  const onAddTable = useCallback(
    (wanted?: string) => {
      let name = "";
      const added = apply((m) => {
        const near = selection.tables.length === 1 ? selection.tables[0] : undefined;
        const result = addTable(m, placeNew(m, near, diagram.current?.spot() ?? { x: 0, y: 0 }));
        name = result.name;
        if (wanted === undefined) return result.model;
        // 物理名に向かない名前は、論理名にする
        if (!/^[\x21-\x7e]+$/.test(wanted)) return updateTable(result.model, name, { logicalName: wanted });
        name = wanted;
        return renameTable(result.model, result.name, wanted);
      });
      if (!added) return;
      setSpot(undefined);
      open({ table: name });
      setEntering(true);
    },
    [apply, open, selection.tables],
  );

  const onAddView = useCallback(() => {
    let name = "";
    const added = apply((m) => {
      const near = selection.tables.length === 1 ? selection.tables[0] : undefined;
      const result = addView(m, placeNew(m, near, diagram.current?.spot() ?? { x: 0, y: 0 }));
      name = result.name;
      return result.model;
    });
    if (!added) return;
    change({ views: true });
    setSpot(undefined);
    open({ table: name });
    setEntering(true);
  }, [apply, change, open, selection.tables]);

  /** 別名で保存する画面を開く。断られた文字が残っていれば、開かずに、その欄に戻る */
  const saveAs = (draft?: { model: Model; name: string }) => {
    if (!hasRejected()) {
      setPopup({ type: "saveAs", ...(draft && { draft }) });
      return;
    }
    // 画面を閉じてからでないと、後ろの欄にフォーカスを移せない
    flushSync(() => setPopup(undefined));
    document.refuseRejected();
  };

  const onArrange = useCallback(() => {
    const names = selection.tables;
    apply((m) => arrange(m, names));
    if (names.length < 2) diagram.current?.showImported();
    else diagram.current?.showChange({ tables: [...names], relations: [] });
  }, [apply, selection.tables]);

  // 画面に出た時点で、見えている内容に合うキーを受け付ける。描画のあとに回すと、その間のキーが前の内容で扱われる
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = isTyping(e.target);
      const within = (area: string) => e.target instanceof Element && e.target.closest(area) !== null;
      const place = {
        editor: within(".editor-dock"),
        diagram: within(".canvas"),
        compare: within(".compare"),
      };
      // 編集欄や衝突の画面から開いた画面で確かめている間に図が変わると、見せている内容が古くなる。戻すのは、画面を閉じてから
      const checking = within(".editor-dock dialog, .conflict dialog");
      const command = (e.ctrlKey || e.metaKey) && !e.altKey;
      const back = e.key === "ArrowLeft" ? -1 : 1;
      const key = e.key.toLowerCase();
      if (asking) {
        // 残っている編集をどうするか決めるまで、今の図を変えない。ブラウザの保存や「開く」も起こさない
        if (command && ["s", "o", "k"].includes(key)) e.preventDefault();
      } else if (command && key === "s") {
        e.preventDefault();
        // DB の種類を選び終えるまでは、画面とファイルの種類が食い違うので、保存しない
        if (popup?.type !== "database") void save();
      } else if (command && key === "o" && !e.shiftKey) {
        // ブラウザに任せると、選んだファイルをこのタブで開いてしまう
        e.preventDefault();
        const free = !popup || popup.type === "menu";
        if (doc && free && !document.conflict && !within(".compare dialog")) {
          // メニューが消える前に、戻る先を決めておく
          if (popup) fileButton.current?.focus();
          // 開いた直後は、まだ図にフォーカスがない。閉じたあとに、図のキーを使えるようにする
          else if (window.document.activeElement === window.document.body) diagram.current?.focus();
          setPopup({ type: "open" });
        }
      } else if (within(".compare dialog")) {
        return;
      } else if (command && (key === "z" || key === "y") && !e.isComposing) {
        // 打ちかけの文字は、ブラウザの「元に戻す」に任せる
        if (isUnfinished(e.target)) return;
        e.preventDefault();
        if (checking || (popup && popup.type !== "settings")) return;
        travel(key === "y" || e.shiftKey ? redo() : undo());
      } else if (key === "k" && (IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.isComposing) {
        // macOS の Ctrl+K は、文字の欄で行末までを消すキーなので、使わない
        e.preventDefault();
        if (!checking && !popup && !document.conflict) setPopup({ type: "search" });
      } else if (e.altKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        // 文字の欄では、macOS なら単語ごとの移動に使う。ほかの OS でも、ブラウザの「戻る」は起こさない
        const text = typing && !["checkbox", "select-one"].includes((e.target as HTMLInputElement).type);
        if (!(text && IS_MAC)) e.preventDefault();
        if (!text && !checking && !popup && !document.conflict) travelVisits(back);
      } else if (checking || popup || document.conflict || e.isComposing) {
        return;
      } else if (place.compare) {
        // 一覧で押したキーで、図のテーブルを消さない
        if (key === "escape") diagram.current?.focus(selection.tables[0]);
      } else if (key === "delete" && !typing) {
        removeSelected();
      } else if (key === "escape") {
        // 編集欄から図へ戻り、図では選択を外す
        if (place.editor) diagram.current?.focus(selection.tables[0]);
        else if (place.diagram) {
          setSelection(NOTHING);
          diagram.current?.focus();
        }
      } else if (place.diagram && !command && !e.altKey) {
        if (key === "n") {
          // 押したキーが、移った先の欄に入らないようにする
          e.preventDefault();
          onAddTable();
        } else if (key === "v") {
          e.preventDefault();
          onAddView();
        } else if (key === "enter" && !(e.target instanceof HTMLButtonElement)) {
          const focused = (e.target as HTMLElement).closest<HTMLElement>(".react-flow__node")?.dataset.id;
          const [only, ...rest] = selection.tables;
          const name = focused ?? (rest.length === 0 ? only : undefined);
          if (name !== undefined) open({ table: name });
          else if (selection.relation !== undefined) open({ relation: selection.relation });
          else return;
          e.preventDefault();
          setEntering(true);
        } else if (e.key === "?") {
          e.preventDefault();
          setPopup({ type: "keys" });
        } else if (e.shiftKey && e.code === "Digit1") {
          diagram.current?.fit();
        } else if (e.shiftKey && e.code === "Digit2") {
          diagram.current?.fit(selection.tables);
        }
      } else if (place.diagram && command && key === "a") {
        e.preventDefault();
        setSelection({ tables: shown ? itemsOf(shown).map((t) => t.name) : [], relation: undefined });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    save,
    undo,
    redo,
    travel,
    removeSelected,
    onAddTable,
    onAddView,
    travelVisits,
    open,
    selection,
    shown,
    popup,
    doc,
    asking,
    document.conflict,
  ]);

  const onOpen = useCallback(
    (name: string | undefined) => {
      setOpened(true);
      if (name === undefined) return;
      diagram.current?.show(name);
      visits.add(name);
    },
    [visits.add],
  );

  const onConnect = useCallback((parent: string, child: string) => {
    setPopup({ type: "relation", parent, child });
  }, []);

  if (document.openError) {
    return <OpenFailure error={document.openError} onRetry={() => void document.open()} />;
  }
  if (!doc || !model || !shown) return <main className="message">{t("common.loading")}</main>;

  const editing = { apply, attempt, remove };
  // 外部キーでつなげるのは、テーブルだけ
  const [first = model.tables[0]?.name, second = first] = selection.tables.filter((name) =>
    model.tables.some((t) => t.name === name),
  );
  const empty = model.tables.length + model.views.length === 0;
  const hidden = shown.views.length < model.views.length;
  const { unchecked } = document;
  /** 選んだ違いを、1 回の編集で取り入れるか戻し、変わったところを見せる。断られたら、理由を返す */
  const onAdopt = (
    name: Message,
    done: Message,
    change: (model: Model) => Model,
    taken?: Taken,
  ): Text | undefined => {
    const adopted = document.adopt(name, done, change, taken);
    if ("refused" in adopted) return adopted.refused;
    // 選んでいたテーブルが、消えたか改名されたかもしれない
    setSelection(NOTHING);
    diagram.current?.showChange(adopted);
    return undefined;
  };
  return (
    <div className="app">
      <header className="toolbar">
        <button
          type="button"
          className="file-name"
          ref={fileButton}
          aria-haspopup="menu"
          aria-expanded={popup?.type === "menu"}
          title={`${visible(doc.place)}\n${t("app.fileHint")}`}
          // 開いているときに押すと、ブラウザが先に閉じる。そのまま開き直さないようにする
          onPointerDown={() => {
            menuWasOpen.current = popup?.type === "menu";
          }}
          onClick={(e) => {
            if (e.detail > 0 && menuWasOpen.current) setPopup(undefined);
            else setPopup({ type: "menu" });
          }}
        >
          <small>{visible(doc.folder.split("/").slice(-2).join("/"))}</small>
          <strong>{visible(doc.fileName)}</strong>
        </button>
        <span className="database">{dialectOf(model).label}</span>
        <span className="status" data-testid="status">
          {saving
            ? t("app.saving")
            : dirty
              ? t("app.unsaved")
              : doc.revision === null
                ? t("app.new")
                : t("app.saved")}
        </span>
        <button
          type="button"
          className="primary"
          disabled={(!dirty && doc.revision !== null) || saving}
          onClick={() => void save()}
        >
          {t("app.save")}
        </button>
        <button type="button" disabled={doc.history.past.length === 0} onClick={() => travel(undo())}>
          {t("common.undo")}
        </button>
        <button type="button" disabled={doc.history.future.length === 0} onClick={() => travel(redo())}>
          {t("app.redo")}
        </button>
        <span className="divider" />
        <button
          type="button"
          aria-label={t("app.back")}
          title={t("app.backHint")}
          disabled={!visits.canGo(-1)}
          onClick={() => travelVisits(-1)}
        >
          ←
        </button>
        <button
          type="button"
          aria-label={t("app.forward")}
          title={t("app.forwardHint")}
          disabled={!visits.canGo(1)}
          onClick={() => travelVisits(1)}
        >
          →
        </button>
        <button type="button" title={t("app.findHint")} onClick={() => setPopup({ type: "search" })}>
          {t("app.find")}
        </button>
        <span className="divider" />
        <button
          type="button"
          disabled={first === undefined}
          onClick={() => first && second && onConnect(first, second)}
        >
          {t("app.addRelationship")}
        </button>
        <button type="button" disabled={empty} title={t("app.arrangeHint")} onClick={onArrange}>
          {t("app.arrange")}
        </button>
        <button type="button" onClick={() => setPopup({ type: "settings" })}>
          {t("app.settings")}
        </button>
        <button type="button" onClick={() => setPopup({ type: "import" })}>
          {t("app.import")}
        </button>
        <button
          type="button"
          title={t("app.compareHint")}
          onClick={() => setPopup({ type: "compare", initial: "opened" })}
        >
          {t("app.compare")}
        </button>
        <button type="button" onClick={() => setPopup({ type: "ddl" })}>
          {t("app.ddl")}
        </button>
        <button
          type="button"
          disabled={itemsOf(shown).length === 0}
          onClick={() => setPopup({ type: "export" })}
        >
          {t("app.export")}
        </button>
        {elsewhere && (
          <span className="elsewhere" role="status">
            {t("app.elsewhere")}
          </span>
        )}
      </header>

      <Sidebar
        items={itemsOf(model)}
        selected={selection.tables}
        onPick={(name) => open({ table: name })}
        onAdd={() => onAddTable()}
        onAddView={onAddView}
      >
        <div className="view-settings">
          <label>
            {t("app.names")}
            <select
              aria-label={t("app.names")}
              value={mode}
              onChange={(e) => change({ mode: e.target.value as NameMode })}
            >
              <option value="logical">{t("term.logicalName")}</option>
              <option value="physical">{t("term.physicalName")}</option>
              <option value="both">{t("app.names.both")}</option>
            </select>
          </label>
          <label>
            {t("app.detail")}
            <select
              aria-label={t("app.detail")}
              value={detail}
              onChange={(e) => change({ detail: e.target.value as Detail })}
            >
              <option value="all">{t("app.detail.all")}</option>
              <option value="keys">{t("app.detail.keys")}</option>
              <option value="names">{t("app.detail.names")}</option>
            </select>
          </label>
          {model.views.length > 0 && (
            <label>
              {t("app.showViews")}
              <input
                type="checkbox"
                checked={settings.views}
                onChange={(e) => {
                  const views = e.target.checked;
                  change({ views });
                  if (views) return;
                  // 見えないものを選んだままにしない
                  const isShown = (name: string) => !model.views.some((v) => v.name === name);
                  setSelection((s) => ({ ...s, tables: s.tables.filter(isShown) }));
                }}
              />
            </label>
          )}
          <LanguageSelect />
          <button
            type="button"
            aria-label={t("app.keys")}
            title={t("app.keysButton")}
            onClick={() => setPopup({ type: "keys" })}
          >
            {t("app.keysButton")}
          </button>
        </div>
      </Sidebar>
      <main className="canvas">
        <Diagram
          ref={diagram}
          model={shown}
          mode={mode}
          detail={detail}
          spot={spot && selection.tables.includes(spot.table) ? spot : undefined}
          marks={comparing && !reviewing ? marks : uncheckedMarks}
          selection={selection}
          onSelect={setSelection}
          onMove={onMove}
          onConnect={onConnect}
          onOpen={onOpen}
        />
        {selection.tables.length > 1 && (
          <fieldset className="align" aria-label={t("app.align")}>
            {t.say(countItems(itemsOf(model).filter((t) => selection.tables.includes(t.name))))}
            {ALIGN.map(([how, label]) => (
              <button key={how} type="button" onClick={() => apply((m) => align(m, selection.tables, how))}>
                {t(label)}
              </button>
            ))}
          </fieldset>
        )}
        {empty && <p className="empty">{t("app.empty")}</p>}
        <OutsideBar
          outside={document.outside}
          unchecked={reviewing ? undefined : unchecked}
          canUndo={document.canUndoOutside}
          onShow={() => {
            setReviewing(true);
            travel(unchecked && changeIn(unchecked, model));
          }}
          onUndo={() => {
            travel(undo());
            diagram.current?.focus();
          }}
          onCheck={() => {
            document.check();
            diagram.current?.focus(selection.tables[0]);
          }}
          onSettle={document.settle}
          onAccept={document.accept}
          unkept={document.unkept}
          onCloseUnkept={() => {
            document.closeUnkept();
            diagram.current?.focus(selection.tables[0]);
          }}
          onReopen={() => {
            // 図の配置に、保存していない変更が残っていることがある
            if (dirty) document.settle();
            else {
              setSelection(NOTHING);
              void document.open();
            }
          }}
        />
      </main>
      {comparing && (
        <ComparePanel
          key={comparing.id}
          doc={doc}
          source={comparing.source}
          // 読み直している間に閉じたら、開き直さない
          onSource={(source) => setComparing((c) => (c?.id === comparing.id ? { ...c, source } : c))}
          onChoose={(initial) => setPopup({ type: "compare", initial })}
          onMarks={setMarks}
          onPick={point}
          onGo={visit}
          onAdopt={onAdopt}
          hidden={reviewing}
          onClose={() => {
            setComparing(undefined);
            diagram.current?.focus(selection.tables[0]);
          }}
        />
      )}
      {unchecked && (
        <OutsideReview
          doc={doc}
          unchecked={unchecked}
          open={reviewing}
          onMarks={setUncheckedMarks}
          onPick={point}
          onGo={visit}
          onRevert={onAdopt}
          onCheck={document.check}
          onClose={() => {
            setReviewing(false);
            diagram.current?.focus(selection.tables[0]);
          }}
        />
      )}
      {opened && (table || view || relation) && (
        <EditorDock
          height={settings.editorHeight}
          onHeight={(editorHeight) => change({ editorHeight })}
          onClose={() => {
            setOpened(false);
            diagram.current?.focus(selection.tables[0]);
          }}
        >
          {table && (
            <TableEditor
              key={editors.of(table.name)}
              model={model}
              table={table}
              {...editing}
              onRenamed={(name) => {
                editors.renamed(table.name, name);
                visits.renamed(table.name, name);
                setSelection({ tables: [name], relation: undefined });
              }}
              onPickRelation={(key) => open({ relation: key })}
              onGo={visit}
              onLeave={() => diagram.current?.focus(table.name)}
            />
          )}
          {view && (
            <ViewEditor
              key={editors.of(view.name)}
              model={model}
              view={view}
              {...editing}
              onRenamed={(name) => {
                editors.renamed(view.name, name);
                visits.renamed(view.name, name);
                setSelection({ tables: [name], relation: undefined });
              }}
              onGo={visit}
            />
          )}
          {relation && (
            <RelationEditor
              key={editors.of(relationKey(relation))}
              model={model}
              relation={relation}
              onGo={visit}
              {...editing}
              onChanged={(key) => {
                editors.renamed(relationKey(relation), key);
                setSelection({ tables: [], relation: key });
              }}
            />
          )}
        </EditorDock>
      )}

      {document.leftovers && (
        <UnsavedDialog
          doc={doc}
          edits={document.leftovers.edits}
          onRestore={document.restore}
          onDone={document.doneAsking}
        />
      )}
      {popup?.type === "menu" && (
        <FileMenu
          current={doc.id}
          openKey={`${IS_MAC ? "Cmd" : "Ctrl"}+O`}
          onOpen={(blocked) => {
            // 画面を閉じたときに、ファイル名のボタンに戻れるようにする
            fileButton.current?.focus();
            setPopup({ type: "open", blocked });
          }}
          onSaveAs={() => {
            fileButton.current?.focus();
            saveAs();
          }}
          onClose={(back) => {
            if (back) fileButton.current?.focus();
            setPopup((p) => (p?.type === "menu" ? undefined : p));
          }}
        />
      )}
      {popup?.type === "open" && (
        <OpenDialog current={doc} blocked={popup.blocked} onClose={() => setPopup(undefined)} />
      )}
      {popup?.type === "saveAs" && (
        <SaveAsDialog
          title={t(popup.draft ? "app.saveDraft" : "app.saveAs")}
          hint={popup.draft ? t("app.saveDraftHint") : t("app.saveAsHint", { file: visible(doc.fileName) })}
          model={popup.draft?.model ?? model}
          initial={popup.draft?.name ?? `${baseName(doc.fileName)}-2`}
          current={doc}
          onSaved={(name, isRecordLeft) => {
            const saved = message(dirty && !popup.draft ? "app.savedAsUnsaved" : "app.savedAs", {
              name: visible(name),
              file: visible(doc.fileName),
            });
            document.setNotice({
              text: isRecordLeft ? sentences(saved, message("app.recordLeft")) : saved,
              error: isRecordLeft,
            });
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "database" && (
        <DatabaseDialog
          initial={model.database}
          onDecide={(database) => {
            document.decide(database);
            setPopup(undefined);
          }}
        />
      )}
      {popup?.type === "search" && (
        <SearchDialog
          model={model}
          recent={visits.recent()}
          onPick={(hit) => {
            setPopup(undefined);
            visit(hit.table, hit.column);
          }}
          onAdd={(name) => {
            setPopup(undefined);
            onAddTable(name);
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "keys" && <KeysDialog onClose={() => setPopup(undefined)} />}
      {popup?.type === "export" && (
        <ExportDialog
          model={shown}
          hidden={hidden}
          fileName={doc.fileName}
          selected={selection.tables}
          settings={settings}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "settings" && (
        <SettingsDialog
          model={model}
          {...editing}
          onConvert={() => setPopup({ type: "convert" })}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "convert" && (
        <ConvertDialog
          doc={doc}
          onSaveAs={(draft, name) => saveAs({ model: draft, name })}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "import" && (
        <ImportDialog
          model={model}
          onImported={(imported, found) => {
            setSelection(NOTHING);
            diagram.current?.showImported();
            apply(
              () => placeAdded(imported.model),
              undefined,
              (step) => recordImport({ ...step, found }, imported.skipped),
            );
          }}
          loadRecord={async () => {
            // 読めないときは、なかったことにせず、前の一覧が分からないものとする
            const { found } = await loadRecord(doc).catch(() => ({ found: UNREAD }));
            return found;
          }}
          recordFile={notImportedPathOf(doc.fileName)}
          onCompare={(initial) => setPopup({ type: "compare", initial })}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "compare" && (
        <CompareDialog
          model={model}
          initial={popup.initial}
          onCompare={(source) => {
            setPopup(undefined);
            setReviewing(false);
            setComparing((c) => ({ id: (c?.id ?? 0) + 1, source }));
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "ddl" && (
        <DdlDialog
          doc={doc}
          onPick={(issue) => {
            setPopup(undefined);
            if (issue.table !== undefined) open({ table: issue.table });
            else if (issue.relation !== undefined) open({ relation: issue.relation });
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "relation" && (
        <RelationDialog
          model={model}
          initial={popup}
          apply={apply}
          onCreated={(key) => {
            setPopup(undefined);
            // 閉じていた編集欄は、開かない。図の高さが変わると、続けて線を引けないため
            setSelection({ tables: [], relation: key });
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {document.conflict && (
        <ConflictDialog
          doc={doc}
          saving={saving}
          onReopen={document.open}
          onOverwrite={(seen) => save({ seen })}
          onSaveAs={() => {
            document.keepEditing();
            saveAs();
          }}
          onClose={document.keepEditing}
        />
      )}
      {notice && (
        // モーダルの上にも出せるよう、popover として最前面に置く
        <div
          key={t.say(notice.text)}
          ref={(e) => e?.showPopover()}
          popover="manual"
          className={`notice${notice.error ? " error" : ""}`}
          role={notice.error ? "alert" : "status"}
        >
          {t.say(notice.text)}
          {notice.undoable && (
            <button type="button" onClick={() => travel(undo())}>
              {t("common.undo")}
            </button>
          )}
          {notice.error && (
            <button type="button" onClick={() => document.setNotice(undefined)}>
              {t("common.close")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 反映したほかの変更のうち、今の図で見せられるもの */
function changeIn({ change, moved }: Remaining, model: Model): Change | undefined {
  const places = new Set(moved.map(({ item }) => item.name));
  const tables = itemsOf(model).flatMap(({ name }) =>
    change.items.has(name) || places.has(name) ? [name] : [],
  );
  const relations =
    tables.length > 0 ? [] : model.relations.map(relationKey).filter((key) => change.relations.has(key));
  return tables.length + relations.length > 0 ? { tables, relations, text: "" } : undefined;
}

/**
 * 編集欄の React の key。改名しても同じ値を保ち、入力のフォーカスを失わない。
 * 別のものを選んだときは違う値になり、打ちかけの文字を持ち越さない。
 */
function useEditorKeys() {
  const [keys] = useState(() => new Map<string, string>());
  const count = useRef(0);
  const of = (name: string) => keys.get(name) ?? name;
  return {
    of,
    renamed(from: string, to: string) {
      const key = of(from);
      keys.set(from, `${from} ${++count.current}`);
      keys.set(to, key);
    },
  };
}

/** 見ていたテーブルの記録。編集の取り消しとは別に、戻る / 進むで行き来する */
function useVisits() {
  const [{ list, at }, setState] = useState<{ list: readonly string[]; at: number }>({ list: [], at: -1 });
  const add = useCallback(
    (name: string) =>
      setState((s) => {
        if (s.list[s.at] === name) return s;
        const next = [...s.list.slice(0, s.at + 1), name].slice(-100);
        return { list: next, at: next.length - 1 };
      }),
    [],
  );
  const renamed = useCallback(
    (from: string, to: string) => setState((s) => ({ ...s, list: s.list.map((n) => (n === from ? to : n)) })),
    [],
  );
  /** 隣へ移り、その名前を返す。なくなったテーブルは飛ばす */
  const move = useCallback(
    (by: -1 | 1, existing: readonly string[]): string | undefined => {
      for (let i = at + by; i >= 0 && i < list.length; i += by) {
        const name = list[i] as string;
        if (!existing.includes(name) || name === list[at]) continue;
        setState({ list, at: i });
        return name;
      }
      return undefined;
    },
    [list, at],
  );
  return {
    add,
    renamed,
    move,
    canGo: (by: -1 | 1) => at + by >= 0 && at + by < list.length,
    recent: () => [...new Set(list.toReversed())],
  };
}
