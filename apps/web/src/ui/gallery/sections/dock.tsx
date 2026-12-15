/**
 * Docks and panels (plan W1/W2, contract C5): a StudioLayout with a
 * collapsible left dock of Panels and Collapsibles, the canvas, the right
 * DockHost and its DockRail. Panels register with useDockPanel from the
 * components that own their data, as S2 and S6 will. The mode switch forces
 * push or overlay, since the gallery is usually wider than 1280 px.
 */
import { GitPullRequestArrow, Info, MessageSquareText, PanelLeftClose, Plus, RotateCcwClock, Search, SlidersHorizontal, Stamp, Table2 } from "lucide-react";
import { useRef, useState } from "react";
import { IconButton } from "../../components/IconButton";
import { Collapsible, Panel } from "../../components/Panel";
import { StatusBar, StatusItem } from "../../components/StatusBar";
import { StudioLayout } from "../../components/StudioLayout";
import { Toolbar } from "../../components/Toolbar";
import { DockHost, DockProvider, DockRail, ResizableDock, type ResizableDockHandle, useDock, useDockPanel } from "../../dock";
import { DefaultGeometry, Extrude, Fillet, Part, ReferencePlane, ReferencePoint, Sketch } from "../../icons/cad/core";
import demoCss from "../layout-demo/demo.css?inline";
import { partStudioGroups } from "../layout-demo/tools";
import sectionCss from "./dock.css?inline";

export const title = "Docks and panels";
export const order = 71;

type Mode = "auto" | "push" | "overlay";

const VARIABLES = [
  ["wall", "2.5 mm", "2.5 mm"],
  ["width", "80 mm", "80 mm"],
  ["depth", "width * 0.625", "50 mm"],
  ["hole_d", "M4_clearance", "4.5 mm"],
];

function TabPanels() {
  useDockPanel(
    {
      id: "variables",
      label: "Variables",
      icon: Table2,
      group: "tab",
      order: 10,
      actions: () => <IconButton label="Add variable" icon={Plus} size={28} />,
      render: () => (
        <table className="ui-lgx-table">
          <thead>
            <tr><th>Name</th><th>Expression</th><th className="num">Value</th></tr>
          </thead>
          <tbody>
            {VARIABLES.map(([n, e, v]) => (
              <tr key={n}><td className="ui-mono">{n}</td><td className="ui-mono">{e}</td><td className="num">{v}</td></tr>
            ))}
          </tbody>
        </table>
      ),
    },
    [],
  );
  useDockPanel(
    {
      id: "configurations",
      label: "Configurations",
      icon: SlidersHorizontal,
      group: "tab",
      order: 20,
      render: () => (
        <ul className="ui-lgx-rows">
          {["Default", "Long (120 mm)", "Short (60 mm)"].map((c, i) => (
            <li key={c} className={i === 0 ? "ui-row ui-row--flat is-selected" : "ui-row ui-row--flat"}>
              {c}
              {i === 0 && <span className="ui-lgx-meta">Active</span>}
            </li>
          ))}
        </ul>
      ),
    },
    [],
  );
  useDockPanel(
    {
      id: "properties",
      label: "Properties",
      icon: Info,
      group: "tab",
      order: 30,
      render: () => (
        <dl className="ui-lgx-props">
          <dt>Part number</dt><dd>BRK-0042</dd>
          <dt>Material</dt><dd>Aluminium 6061</dd>
          <dt>Mass</dt><dd className="num">212 g</dd>
          <dt>Revision</dt><dd>B</dd>
        </dl>
      ),
    },
    [],
  );
  return null;
}

function DocumentPanels() {
  const [comments, setComments] = useState(5);
  useDockPanel(
    {
      id: "history",
      label: "Versions & history",
      icon: RotateCcwClock,
      group: "document",
      order: 10,
      render: () => (
        <ul className="ui-lgx-list history-drawer">
          {[["Fillet radius 2 mm", "Ada Lovelace", "2 min ago"], ["Added Extrude 1", "You", "14 min ago"], ["V3: Ready for review", "Grace Hopper", "Yesterday"], ["Sketch 1", "You", "Yesterday"]].map(([t, who, when]) => (
            <li key={t} className="list-row"><span className="ui-lgx-strong">{t}</span><span className="ui-lgx-meta">{who} · {when}</span></li>
          ))}
        </ul>
      ),
    },
    [],
  );
  useDockPanel(
    {
      id: "reviews",
      label: "Reviews",
      icon: GitPullRequestArrow,
      group: "document",
      order: 20,
      badge: () => 2,
      badgeLabel: (n) => `${n} open reviews`,
      render: () => (
        <ul className="ui-lgx-list">
          <li><span className="ui-lgx-strong">Thicker mounting tabs</span><span className="ui-lgx-meta">Open · 3 changes</span></li>
          <li><span className="ui-lgx-strong">M4 clearance holes</span><span className="ui-lgx-meta">Open · 1 change</span></li>
        </ul>
      ),
    },
    [],
  );
  useDockPanel(
    { id: "releases", label: "Releases", icon: Stamp, group: "document", order: 30, render: () => <p className="ui-lgx-empty">No releases yet. Release a version to stamp a revision.</p> },
    [],
  );
  useDockPanel(
    {
      id: "comments",
      label: "Comments",
      icon: MessageSquareText,
      group: "document",
      order: 40,
      badge: () => comments,
      badgeLabel: (n) => `${n} unresolved`,
      render: () => (
        <div className="ui-lgx-comments">
          <p className="ui-lgx-meta">{comments} unresolved</p>
          <button type="button" className="ui-lgx-link" onClick={() => setComments((c) => Math.max(0, c - 1))}>
            Resolve one
          </button>
        </div>
      ),
    },
    [comments],
  );
  return null;
}

function FeatureTree({ onCollapse }: { onCollapse: () => void }) {
  return (
    <>
      <Panel
        title="Features"
        grow
        persistId="gallery.features"
        actions={
          <>
            <IconButton label="Find feature" icon={Search} size={28} />
            <IconButton label="Collapse panel" icon={PanelLeftClose} size={28} shortcut="Mod+\" onClick={onCollapse} />
          </>
        }
      >
        {/* Leaves are .ui-row: they keep the chevron's column, so Sketch 1 lines up with Origin and planes. */}
        <Collapsible id="gallery.default-geometry" title="Origin and planes" icon={<DefaultGeometry size={16} aria-hidden="true" />}>
          <ul className="ui-lgx-rows">
            <li className="ui-row"><ReferencePoint size={16} aria-hidden="true" /> Origin</li>
            <li className="ui-row"><ReferencePlane size={16} aria-hidden="true" /> Top</li>
            <li className="ui-row"><ReferencePlane size={16} aria-hidden="true" /> Front</li>
            <li className="ui-row"><ReferencePlane size={16} aria-hidden="true" /> Right</li>
          </ul>
        </Collapsible>
        <ul className="ui-lgx-rows">
          <li className="ui-row"><Sketch size={16} aria-hidden="true" /> Sketch 1</li>
          <li className="ui-row is-selected"><Extrude size={16} aria-hidden="true" /> Extrude 1</li>
          <li className="ui-row"><Fillet size={16} aria-hidden="true" /> Fillet 1</li>
        </ul>
      </Panel>
      <Panel title="Parts" count={2} collapsible persistId="gallery.parts">
        <ul className="ui-lgx-rows">
          <li className="ui-row"><Part size={16} aria-hidden="true" /> Bracket <span className="ui-lgx-meta num">212 g</span></li>
          <li className="ui-row"><Part size={16} aria-hidden="true" /> Cover <span className="ui-lgx-meta num">48 g</span></li>
        </ul>
      </Panel>
    </>
  );
}

function OpenButtons() {
  const dock = useDock();
  return (
    <div className="ui-lgx-row ui-lgx-dock-controls">
      <span className="ui-lgx-meta">Open from code (useDock):</span>
      {["variables", "history", "comments"].map((id) => (
        <button key={id} type="button" className="ui-lgx-chipbtn" aria-pressed={dock.active === id} onClick={() => dock.toggle(id)}>
          {id}
        </button>
      ))}
      <span className="ui-lgx-meta">active: {dock.active ?? "none"}</span>
    </div>
  );
}

export default function DockSection() {
  const [mode, setMode] = useState<Mode>("auto");
  const leftDock = useRef<ResizableDockHandle>(null);
  const groups = partStudioGroups(() => {});
  return (
    <div className="ui-lgx ui-lgx-dock">
      <style>{demoCss + sectionCss}</style>
      <p className="ui-lgx-lead">
        The left dock (264 px, 200 to 480) collapses to a 40 px rail; the right dock (320 px, 280 to 560) shows one panel at a time from the rail.
        At 1280 px and wider docks push the canvas; below, they float over it with a shadow and no scrim. Drag a splitter, or focus it and use ←/→
        (Shift for 64 px), Home/End, Enter to collapse; double-click resets. Opening a panel moves focus to its title; Esc inside closes it.
      </p>
      <div className="ui-lgx-row" role="radiogroup" aria-label="Dock mode">
        {(["auto", "push", "overlay"] as Mode[]).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} className="ui-lgx-chipbtn" onClick={() => setMode(m)}>
            {m === "auto" ? "Auto (1280 px breakpoint)" : m === "push" ? "Push" : "Overlay"}
          </button>
        ))}
      </div>
      <DockProvider defaultActive="comments">
        <TabPanels />
        <DocumentPanels />
        <OpenButtons />
        <div className="ui-lgx-studio">
          <StudioLayout
            toolbar={<Toolbar aria-label="Component tools" persistKey="gallery-dock" groups={groups} />}
            left={
              <ResizableDock ref={leftDock} side="left" label="Features" persistKey="gallery.left" mode={mode} collapsible>
                <FeatureTree onCollapse={() => leftDock.current?.collapse()} />
              </ResizableDock>
            }
            canvas={
              <div className="ui-lgx-canvas">
                <span className="ui-lgx-canvas-note">Canvas</span>
              </div>
            }
            right={
              <>
                <DockHost mode={mode} persistKey="gallery.right" />
                <DockRail />
              </>
            }
            status={
              <StatusBar
                left={<StatusItem tone="success" live>Up to date</StatusItem>}
                right={<StatusItem muted numeric>42 ms</StatusItem>}
              />
            }
          />
        </div>
      </DockProvider>
    </div>
  );
}
