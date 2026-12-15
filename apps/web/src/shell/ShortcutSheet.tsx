/**
 * Every shortcut that works right now, grouped (plan section 2.6, keyboard
 * map). It reads the command registry, so a tab, sketch or dialog that is
 * open adds its own keys, and lists the keys that work everywhere. Opened
 * from Help or with "?".
 */
import { phrase } from "../i18n";
import { useRef } from "react";
import { type Command, Dialog, Kbd, useCommandList } from "../ui";
import { PTT_LABEL, talkSurfaceOpen, usePushToTalk } from "../ai/voice/pushToTalk";
import { COMMAND_GROUPS as GROUPS } from "./commandMeta";


/** Keys that work everywhere but are not commands of their own (plan 2.6). */
const EVERYWHERE: { label: string; shortcut: string }[] = [
  { label: "Back out one level", shortcut: "Escape" },
  { label: "Rename the selected item", shortcut: "F2" },
  { label: "Open the context menu", shortcut: "Shift+F10" },
  { label: "Move between controls", shortcut: "Tab" },
];

const hasShortcut = (c: Command) => !!c.shortcut;

export function ShortcutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const commands = useCommandList(hasShortcut);
  const ptt = usePushToTalk();
  // Only where the Talk button is (a Component, an Assembly): elsewhere the key does nothing.
  const pttKey = ptt.on && talkSurfaceOpen() ? ptt.binding : null;
  const groups = GROUPS.map(([g, title]) => [title, commands.filter((c) => c.group === g)] as const).filter(([, cs]) => cs.length);
  // Focus starts on the list, not the close button, whose tooltip would cover the first group.
  const body = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={phrase("Keyboard shortcuts")}
      description="Shortcuts for what is open now. Keys don't act while you type in a field."
      size={groups.length > 3 ? 800 : 560}
      initialFocus={body}
    >
      <div className="sh-shortcuts" ref={body} tabIndex={-1}>
        {groups.map(([title, cs]) => (
          <section key={title} className="sh-shortcuts-group">
            <h3 className="sh-shortcuts-title">{title}</h3>
            <dl className="sh-shortcuts-list">
              {cs.map((c) => (
                <div key={c.id} className="sh-shortcuts-row">
                  <dt>{c.label}</dt>
                  <dd>
                    <Kbd shortcut={c.shortcut!} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {pttKey && (
          <section className="sh-shortcuts-group">
            <h3 className="sh-shortcuts-title">{phrase("Voice")}</h3>
            <dl className="sh-shortcuts-list">
              <div className="sh-shortcuts-row">
                <dt>{PTT_LABEL}</dt>
                <dd>
                  <Kbd shortcut={pttKey} />
                </dd>
              </div>
            </dl>
          </section>
        )}
        <section className="sh-shortcuts-group">
          <h3 className="sh-shortcuts-title">{phrase("Everywhere")}</h3>
          <dl className="sh-shortcuts-list">
            {EVERYWHERE.map((k) => (
              <div key={k.label} className="sh-shortcuts-row">
                <dt>{k.label}</dt>
                <dd>
                  <Kbd shortcut={k.shortcut} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </Dialog>
  );
}

export default ShortcutSheet;
