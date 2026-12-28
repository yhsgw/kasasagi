import type { Key } from "../../i18n/message.ts";
import { useText } from "../text.tsx";
import { Dialog } from "./fields.tsx";

const KEYS = [
  [
    "shortcuts.anywhere",
    [
      ["Ctrl+K", "shortcuts.find"],
      ["Alt+← / Alt+→", "shortcuts.visited"],
      ["Ctrl+Z / Ctrl+Shift+Z", "shortcuts.undo"],
      ["Ctrl+S", "shortcuts.save"],
      ["Ctrl+O", "shortcuts.open"],
      ["Esc", "shortcuts.escape"],
      ["Alt+Shift+↑ / ↓", "shortcuts.height"],
    ],
  ],
  [
    "shortcuts.diagram",
    [
      ["N", "shortcuts.addTable"],
      ["V", "shortcuts.addView"],
      ["Enter", "shortcuts.edit"],
      ["Delete", "shortcuts.delete"],
      ["Shift+1 / Shift+2", "shortcuts.show"],
      ["Ctrl+A", "shortcuts.selectAll"],
      ["?", "shortcuts.help"],
    ],
  ],
  [
    "shortcuts.columns",
    [
      ["Enter / Shift+Enter", "shortcuts.nextRow"],
      ["↑ / ↓", "shortcuts.moveRow"],
      ["Alt+↑ / Alt+↓", "shortcuts.dragRow"],
      ["Ctrl+Enter", "shortcuts.insertRow"],
    ],
  ],
  [
    "shortcuts.compare",
    [
      ["↑ / ↓", "shortcuts.pick"],
      ["Space", "shortcuts.choose"],
      ["Home / End / PageUp / PageDown", "shortcuts.jump"],
      ["Enter", "shortcuts.toTable"],
      ["Esc", "shortcuts.toDiagram"],
    ],
  ],
  [
    "shortcuts.opening",
    [
      ["↑ / ↓ / Home / End", "shortcuts.openItems"],
      ["Enter", "shortcuts.openItem"],
      ["Backspace", "shortcuts.openParent"],
    ],
  ],
  ["shortcuts.viewSql", [["Ctrl+Enter", "shortcuts.confirmSql"]]],
] as const satisfies [Key, [string, Key][]][];

export function KeysDialog({ onClose }: { onClose(): void }) {
  const t = useText();
  return (
    <Dialog title={t("app.keys")} onClose={onClose}>
      {KEYS.map(([place, keys]) => (
        <section key={place}>
          <h3>{t(place)}</h3>
          <dl className="keys">
            {keys.map(([key, what]) => (
              <div key={key}>
                <dt>
                  <kbd>{key}</kbd>
                </dt>
                <dd>{t(what)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className="hint">{t("shortcuts.mac")}</p>
    </Dialog>
  );
}
