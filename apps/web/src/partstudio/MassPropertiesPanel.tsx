/**
 * The Mass properties dock panel (plan §4.6 item 15, PS-13): mass, volume,
 * area, density, centre of mass and where it is, the inertia tensor about it,
 * principal moments, radii of gyration, the stability on the parts' lowest
 * points, and the parts' shares of the mass. It weighs the selected parts,
 * or every part when none is selected. Each part's density can be typed in
 * the table; a part without one is named, never silently left out.
 *
 * The centre of gravity is drawn in the view while the panel is open, and on
 * any selected part while it is closed, unless turned off.
 */
import { phrase } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCopy, Crosshair, Scale, ServerOff } from "lucide-react";
import { EmptyState, formatLength, formatMass, IconButton, toast, useCommands, useDock, useDockPanel, usePersistentState, type LengthUnit } from "../ui";
import type { OverlayContext } from "../viewport/types";
import { bodyOfRef, formatArea, formatVolume } from "./measure";
import type { PartRow } from "./PartsList";
import { lowestPartPoints, partMassItem, planarFaces } from "./massProps";
import { massReport, reportTable, type MassReport } from "../massprops/report";
import { DownloadMassJson, formatInertia, MassReportView } from "../massprops/MassReportView";
import { CgMarkerLayer } from "../massprops/cgLayer";
import { why } from "./disabled";

export const MASS_PANEL = "mass-properties";

interface Props {
  report: MassReport | null;
  /** The parts are the selection (not every part). */
  selected: boolean;
  names: string;
  units: LengthUnit;
  /** Why there is nothing to weigh: no kernel (local mode). */
  offline?: string | null;
  /** Number of failing features in the last rebuild: hide misleading partial mass when > 0. */
  rebuildErrors?: number;
  showMarker: boolean;
  onShowMarker(on: boolean): void;
  onDensity?: (id: string, density: number | null) => void;
  faceName?: (ref: string) => string;
}

export function MassPropertiesPanel({ report, selected, names, units, offline, rebuildErrors = 0, showMarker, onShowMarker, onDensity, faceName }: Props) {
  if (offline) return <EmptyState size="sm" icon={ServerOff} title={phrase("Mass properties need a Thrivima server")} description={offline} />;
  if (rebuildErrors > 0) return <EmptyState size="sm" icon={Scale} title={phrase("Rebuild has feature errors")} description="Fix the failing features to see accurate mass, centre of mass and inertia." />;
  if (!report || !report.count) return <EmptyState size="sm" icon={Scale} title={phrase("No parts yet")} description="Extrude a sketch to make a part; its mass, centre of mass and inertia show here." />;
  return (
    <MassReportView
      report={report} units={units} itemLabel="Part" showMarker={showMarker} onShowMarker={onShowMarker} onDensity={onDensity} faceName={faceName}
      scope={selected ? `Selected: ${names}` : `All parts (${report.count}). Select parts to weigh only those.`}
      materialHint="Type a density in the table, or right-click a part and choose Properties to set a material."
      volume={(v) => formatVolume(v, units)} area={(a) => formatArea(a, units)}
      supportControl={<p className="mp-fine">{phrase("Stands on the parts' lowest points (within 0.5 mm of the lowest Z), Z up.")}</p>}
    />
  );
}

/** The panel header's Copy: a table for a spreadsheet. */
export function CopyMassButton({ report, units }: { report: MassReport | null; units: LengthUnit }) {
  const copy = () => {
    if (!report) return;
    const text = reportTable(report, { length: (mm) => formatLength(mm, units), volume: (v) => formatVolume(v, units), area: (a) => formatArea(a, units), mass: formatMass, inertia: formatInertia });
    void navigator.clipboard?.writeText(text).then(
      () => toast({ title: "Mass properties copied", description: "Paste them into a spreadsheet.", tone: "success" }),
      () => toast({ title: "Couldn't copy", description: "The browser didn't allow the clipboard.", tone: "warning" }),
    );
  };
  return <IconButton size={24} label="Copy as a table" description="Tab-separated, for a spreadsheet: parts, inertia, principal moments and stability" icon={ClipboardCopy} onClick={copy} {...why(!report?.count && "No parts to copy.")} />;
}

/** Registers the panel in the dock (C5) for the Component's parts and selection, and draws the centre of gravity. */
export function useMassPropertiesPanel({ rows, selection, units, offline, rebuildErrors = 0, overlay, theme, onDensity, describe }: {
  rows: readonly PartRow[];
  selection: ReadonlySet<string>;
  units: LengthUnit;
  offline: string | null;
  rebuildErrors?: number;
  overlay?: OverlayContext | null;
  theme?: "dark" | "light";
  /** Absent when the document is read-only. */
  onDensity?: (id: string, density: number | null) => void;
  describe?: (ref: string) => string;
}) {
  const dock = useDock();
  const [showMarker, setShowMarker] = usePersistentState<boolean>("partstudio.cgMarker", true, (v): v is boolean => typeof v === "boolean");
  // A face, an edge or the part itself picks the part.
  const picked = new Set([...selection].map((ref) => (ref.startsWith("body:") ? ref.slice(5) : bodyOfRef(rows.map((r) => r.body), ref))).filter((id): id is string => !!id));
  const chosen = rows.filter((r) => picked.has(r.body.id));
  const scope = chosen.length ? chosen : rows;
  const key = JSON.stringify([scope.map((r) => [r.body.id, r.body.name, r.material, r.density, r.mass, r.body.mass, r.body.positions.length]), chosen.length > 0]);
  const report = useMemo(() => {
    if (!scope.length) return null;
    const items = scope.map(partMassItem);
    const support = lowestPartPoints(scope);
    return massReport(items, { support: support.length ? { support } : null, faces: planarFaces(scope) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const names = chosen.length === 1 ? chosen[0].body.name ?? chosen[0].body.id : `${chosen.length} parts`;
  const open = dock.active === MASS_PANEL;

  const effectiveReport = rebuildErrors > 0 ? null : report;

  useDockPanel(
    {
      id: MASS_PANEL, label: "Mass properties", icon: Scale, group: "tab", order: 30,
      description: "Mass, centre of mass, inertia, principal moments and stability of the selected parts, or of all of them.",
      actions: () => <><CopyMassButton report={effectiveReport} units={units} /><DownloadMassJson report={effectiveReport} name={chosen.length === 1 ? names : "parts"} /></>,
      render: () => (
        <MassPropertiesPanel
          report={effectiveReport} selected={chosen.length > 0} names={names} units={units} offline={offline} rebuildErrors={rebuildErrors}
          showMarker={showMarker} onShowMarker={setShowMarker} onDensity={onDensity} faceName={describe}
        />
      ),
    },
    [effectiveReport, units, offline, rebuildErrors, showMarker, !!onDensity, names],
  );
  useCommands(
    "tab",
    [
      {
        id: "panel.mass-properties",
        label: "Mass properties",
        group: "panel",
        icon: Scale,
        keywords: ["mass", "weight", "volume", "area", "density", "inertia", "cg", "cog", "centre of mass", "center of mass", "balance"],
        description: "Open the Mass properties panel: mass, centre of mass, inertia, principal moments and stability",
        run: () => dock.toggle(MASS_PANEL),
      },
      {
        id: "view.cgMarker", label: showMarker ? "Hide centre of gravity" : "Show centre of gravity", group: "view", icon: Crosshair,
        keywords: ["cg", "cog", "centre of mass", "center of mass", "mass properties", "inertia", "principal axes", "balance"],
        description: "The centre of mass with its principal axes: drawn while Mass properties is open, and on the selected parts",
        run: () => setShowMarker(!showMarker),
      },
    ],
    [showMarker, dock],
  );

  // ------------------------------------------------------------- the marker
  const layer = useRef<CgMarkerLayer | null>(null);
  const [layerReady, setLayerReady] = useState(0);
  useEffect(() => {
    if (!overlay) return;
    layer.current = new CgMarkerLayer(overlay);
    setLayerReady((n) => n + 1);
    return () => {
      layer.current?.dispose();
      layer.current = null;
    };
  }, [overlay]);
  const draw = !offline && rebuildErrors === 0 && showMarker && !!report?.com_mm && (open || chosen.length > 0);
  useEffect(() => {
    layer.current?.set(
      draw && report?.com_mm ? { com: report.com_mm, axes: report.principal?.axes ?? null, label: "CG", stability: open ? report.stability ?? null : null } : null,
      theme ?? "dark",
    );
  }, [draw, report, theme, layerReady, open]);
}
