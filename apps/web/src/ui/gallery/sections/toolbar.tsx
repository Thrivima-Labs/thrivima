/**
 * Toolbar (plan section 2.5): the Component row of W2 at 1440, 1280 and
 * 1024 px, a frame you can drag narrower, the sketch row of W3 with Finish and
 * Cancel pinned, local mode with server-only tools disabled, and single
 * button states. Every frame reports the collapse step it reached.
 */
import { Check, Search, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Input } from "../../components/Input";
import { Kbd } from "../../components/Kbd";
import { Toolbar, ToolbarButton, type ToolbarGroup, ToolbarSeparator } from "../../components/Toolbar";
import demoCss from "../layout-demo/demo.css?inline";
import { partStudioGroups, SelectIcon, sketchGroups } from "../layout-demo/tools";
import sectionCss from "./toolbar.css?inline";

export const title = "Toolbar";
export const order = 70;

const STEPS = [
  "every label shown",
  "labels dropped below priority 1",
  "priority-1 labels dropped, Sketch keeps its own",
  "groups moved into More",
  "single tools moved into More",
  "kept labels dropped",
  "priority-1 tools moved (narrower than designed)",
];

/** Reads the toolbar's data-step inside `ref`, live. */
function useStep(ref: RefObject<HTMLElement | null>) {
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const s = el.querySelector("[data-step]")?.getAttribute("data-step");
      setStep(s == null ? null : Number(s));
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ["data-step"] });
    return () => mo.disconnect();
  }, [ref]);
  return step;
}

function Frame({ width, caption, resizable, children }: { width?: number; caption: ReactNode; resizable?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const step = useStep(ref);
  return (
    <figure className="ui-lgx-figure" style={width ? { maxWidth: width } : undefined}>
      <figcaption className="ui-lgx-caption">
        <strong>{caption}</strong>
        {step != null && <span>Step {step}: {STEPS[step]}</span>}
      </figcaption>
      <div ref={ref} className={resizable ? "ui-lgx-tbframe is-resizable" : "ui-lgx-tbframe"}>
        {children}
      </div>
    </figure>
  );
}

/** The toolbar's find field: an Input at the 32 px toolbar size, its shortcut shown as a chip. */
function FindTool() {
  return <Input size={32} className="ui-lgx-find" aria-label="Find tool" placeholder="Find tool" prefix={<Search aria-hidden="true" />} suffix={<Kbd shortcut="/" />} />;
}

export default function ToolbarSection() {
  const [last, setLast] = useState<string | null>(null);
  const [construction, setConstruction] = useState(false);
  const studio = useMemo(() => partStudioGroups(setLast), []);
  const local = useMemo(() => partStudioGroups(setLast, { local: true }), []);
  const sketch = useMemo(
    () => sketchGroups(setLast, { construction, toggleConstruction: () => setConstruction((c) => !c) }),
    [construction],
  );
  const toolCount = studio.reduce((n, g) => n + g.items.reduce((m, it) => m + Math.max(1, it.kind === "split" || it.kind === "menu" ? (it.items?.length ?? 1) : 1), 0), 0);

  const studioRow = (groups: ToolbarGroup[], key: string) => <Toolbar aria-label="Component tools" persistKey={`gallery-${key}`} groups={groups} trailing={<FindTool />} />;
  const sketchRow = (key: string) => (
    <Toolbar
      aria-label="Sketch tools"
      persistKey={`gallery-sketch-${key}`}
      groups={sketch}
      leading={
        <>
          <ToolbarButton stopKey="select" label="Select" icon={SelectIcon} shortcut="S" pressed onClick={() => setLast("Select")} />
          <ToolbarSeparator />
        </>
      }
      trailing={
        <>
          <ToolbarButton stopKey="finish" label="Finish sketch" icon={Check} shortcut="Mod+Enter" variant="primary" onClick={() => setLast("Finish sketch")} />
          <ToolbarButton stopKey="cancel" label="Cancel" icon={X} shortcut="Escape" onClick={() => setLast("Cancel")} />
        </>
      }
    />
  );

  return (
    <div className="ui-lgx ui-lgx-toolbar">
      <style>{demoCss + sectionCss}</style>
      <p className="ui-lgx-lead">
        {toolCount} Component tools in 8 groups. The row never scrolls: as it narrows, labels go from tools below priority 1, then from priority-1
        tools (Sketch keeps its own), then whole groups move into More, least important first. Arrow keys move between tools, ↓ opens a list,
        and a split button remembers the last tool used from its list.
      </p>
      <p className="ui-lgx-log" role="status">
        Last tool run: <strong>{last ?? "none yet"}</strong>
      </p>

      <Frame width={1440} caption="1440 px">{studioRow(studio, "1440")}</Frame>
      <Frame width={1280} caption="1280 px">{studioRow(studio, "1280")}</Frame>
      <Frame width={1024} caption="1024 px">{studioRow(studio, "1024")}</Frame>
      <Frame caption="Drag the frame's corner to resize" resizable>
        {studioRow(studio, "free")}
      </Frame>

      <h3 className="ui-lgx-h">Sketch mode (W3)</h3>
      <p className="ui-lgx-lead">Select is pinned at the start; Finish sketch and Cancel are pinned at the end and never overflow.</p>
      <Frame width={1440} caption="1440 px">{sketchRow("1440")}</Frame>
      <Frame width={1024} caption="1024 px">{sketchRow("1024")}</Frame>
      <Frame width={820} caption="820 px (tablet)">{sketchRow("820")}</Frame>

      <h3 className="ui-lgx-h">Local mode</h3>
      <p className="ui-lgx-lead">Kernel-only tools stay visible and focusable, disabled with the reason in their tooltip.</p>
      <Frame width={1440} caption="1440 px, local">{studioRow(local, "local")}</Frame>

      <h3 className="ui-lgx-h">Button states</h3>
      <div className="ui-lgx-tbframe ui-lgx-states">
        <Toolbar
          aria-label="Button states"
          persistKey="gallery-states"
          groups={[
            {
              id: "states",
              label: "States",
              items: [
                { id: "default", label: "Default", icon: studio[1].items[1].icon, priority: 1, onClick: () => setLast("Default") },
                { id: "pressed", label: "Pressed", icon: studio[2].items[0].icon, priority: 1, pressed: true, onClick: () => setLast("Pressed") },
                { id: "disabled", label: "Disabled", icon: studio[2].items[2].icon, priority: 1, disabled: true, disabledReason: "Requires a Thrivima server" },
                { id: "primary", label: "Primary", icon: Check, priority: 1, variant: "primary", onClick: () => setLast("Primary") },
                { id: "textonly", label: "Text only", priority: 1, onClick: () => setLast("Text only") },
              ],
            },
            { id: "lists", label: "Lists", items: [{ ...studio[1].items[0], id: "split-demo", priority: 1 }, { ...studio[4].items[0], id: "menu-demo", priority: 1 }] },
          ]}
          trailing={
            <>
              <ToolbarButton stopKey="c1" label="Revolve" icon={studio[1].items[1].icon} compact onClick={() => setLast("Revolve")} />
              <ToolbarButton stopKey="c2" label="Shell" icon={studio[2].items[2].icon} compact pressed />
              <ToolbarButton stopKey="c3" label="Draft" icon={studio[2].items[3].icon} compact disabled disabledReason="Select a body first" />
            </>
          }
        />
      </div>
    </div>
  );
}
