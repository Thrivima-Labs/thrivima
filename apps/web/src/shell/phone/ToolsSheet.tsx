/**
 * Tools (docs/design/mobile-chat.md §3.3): on a phone the one way to every
 * operation of the open element besides the chat, since the rail and the
 * Component's tool row are gone. A bottom sheet over the canvas, one sheet at
 * a time with the others (sheets.ts); a tap closes it and runs the tool on the
 * next frame, so the dialog it opens can take focus.
 */
import { phrase } from "../../i18n";
import { ChevronDown, Info, LayoutGrid, Search, X } from "lucide-react";
import { forwardRef, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { notInKernel } from "../../partstudio/draft";
import { IconButton, Input, registry, runCommand, useDock, useDockStore, usePhone } from "../../ui";
import { BottomSheet } from "../../ui/components/BottomSheet";
import { railButtonKey } from "../../ui/dock/DockRail";
import { announceSheet, onOtherSheet } from "../../ui/dock/sheets";
import { featureClass, featureClassName } from "../../ui/icons/featureClass";
import { useBackCloses } from "./back";
import { findTools, type ToolItem, toolSections } from "./toolsModel";

export const ToolsButton = forwardRef<HTMLButtonElement, { open: boolean; onClick: () => void }>(function ToolsButton({ open, onClick }, ref) {
  // A phone has no tooltip to name four squares, and this is its one door to the tools: the word stands under them.
  if (usePhone())
    return (
      <button ref={ref} type="button" className="phone-chat-tools phone-chat-tab" aria-haspopup="dialog" aria-expanded={open} onClick={onClick}>
        <LayoutGrid size={20} aria-hidden="true" />
        <span>{phrase("Tools")}</span>
      </button>
    );
  return (
    <IconButton ref={ref} label="Tools" icon={LayoutGrid} className="phone-chat-tools" aria-haspopup="dialog" aria-expanded={open} pressed={open} onClick={onClick} />
  );
});

export function ToolsSheet({ kind, readOnly, onClose }: { kind: string | undefined; readOnly?: string; /** `back`: focus returns to the Tools button. */ onClose: (back: boolean) => void }) {
  const store = useDockStore();
  const dock = useDock();
  const phone = usePhone();
  const version = useSyncExternalStore(registry.subscribe, registry.getVersion);
  const [q, setQ] = useState("");
  const [why, setWhy] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const head = useRef<HTMLHeadingElement>(null);
  const sections = useMemo(
    () =>
      toolSections({
        kind,
        readOnly,
        phone,
        hidden: (k) => !!notInKernel(k),
        panels: store?.list() ?? [],
        commands: registry.entries().map(({ command: c, scope }) => ({
          id: c.id, label: c.label, group: c.group, scope, icon: c.icon, keywords: c.keywords, description: c.description,
          reason: c.enabled?.() === false ? (c.disabledReason?.() ?? "Not available right now.") : null,
        })),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, dock, kind, readOnly, phone],
  );
  const found = q.trim() ? findTools(sections, q) : null;

  useLayoutEffect(() => head.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    announceSheet("phone-tools", "sheet");
    return onOtherSheet("phone-tools", () => onClose(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useBackCloses(true, () => onClose(false));

  const run = (it: ToolItem) => {
    if (it.reason) return setWhy(`${phrase(it.label)}: ${phrase(it.reason)}`);
    onClose(false);
    requestAnimationFrame(() => (it.panel ? store?.open(it.panel) : runCommand(it.command!)));
  };
  const cell = (it: ToolItem) => {
    if (it.heading) return <p key={it.key} className="phone-tools-caption">{phrase(it.label)}</p>;
    const Glyph = it.icon;
    if (it.items) {
      const on = open.has(it.key);
      return (
        <div key={it.key} className="phone-tools-list">
          <button type="button" className="phone-tools-more" aria-expanded={on} onClick={() => setOpen((s) => new Set(on ? [...s].filter((k) => k !== it.key) : [...s, it.key]))}>
            {Glyph && <Glyph size={20} aria-hidden="true" />}
            <span>{it.label}</span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          {on && <div className="phone-tools-grid">{it.items.map(cell)}</div>}
        </div>
      );
    }
    const fc = it.command?.startsWith("feature.") ? featureClassName(featureClass(it.command.slice(8))) : "";
    return (
      <button
        key={it.key}
        type="button"
        className={`phone-tools-cell${fc ? ` ${fc}` : ""}`}
        aria-disabled={it.reason ? true : undefined}
        title={it.description}
        // The rail's hook: lessons point at a panel's button by it, and phones have no rail.
        data-dock-button={it.panel && store ? railButtonKey(store.hostId, it.panel) : undefined}
        onClick={() => run(it)}
      >
        {Glyph && <span className="phone-tools-icon" aria-hidden="true"><Glyph size={20} /></span>}
        <span>{it.label}</span>
      </button>
    );
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    onClose(true);
  };

  return (
    <div className="phone-tools" role="dialog" aria-label={phrase("Tools")} onKeyDown={onKeyDown}>
      <BottomSheet label="Tools" className="phone-tools-sheet" onDismiss={() => onClose(true)}>
        <div className="phone-tools-head">
          <h2 ref={head} tabIndex={-1}>{phrase("Tools")}</h2>
          <IconButton label="Close tools" icon={X} onClick={() => onClose(true)} />
        </div>
        <div className="phone-tools-find">
          <Input type="search" value={q} placeholder={phrase("Find a tool")} aria-label={phrase("Find a tool")} prefix={<Search size={16} aria-hidden="true" />} onChange={(e) => setQ(e.target.value)} />
        </div>
        {/* A finger gets no tooltip: a tool that can't run says why here, in words, when it is tapped. */}
        <p className="phone-tools-why" role="status">
          {why && phone && <Info size={18} aria-hidden="true" />}
          {why}
        </p>
        <div className="phone-tools-body">
          {found ? (
            found.length ? <div className="phone-tools-grid">{found.map(cell)}</div> : <p className="phone-tools-note">{phrase("No tool matches")} "{q}"</p>
          ) : (
            sections.map((s) => (
              <section key={s.id}>
                <h3>{phrase(s.title)}</h3>
                {s.note ? <p className="phone-tools-note">{s.note}</p> : <div className="phone-tools-grid">{s.items.map(cell)}</div>}
              </section>
            ))
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
