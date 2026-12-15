/**
 * Mass properties of an assembly, or of the selected instances: total mass,
 * centre of mass in assembly coordinates, the inertia tensor about it,
 * principal moments, each instance's share of the mass, and the tip-over
 * stability on the assembly's lowest points or on chosen supports (wheels,
 * feet). The centre of gravity is drawn in the view while the panel is open.
 *
 * Each instance is its part's kernel properties (exact B-rep: volume, centre,
 * unit-density tensor) placed by the instance's transform; a part with no
 * kernel tensor (a linked document's mesh, an older server) is integrated
 * from its mesh. Densities come from the part's material, the BOM, or a
 * library part's datasheet mass, as the URDF export reads them.
 */
import { phrase } from "../../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCopy, Scale } from "lucide-react";
import { Button, EmptyState, formatLength, formatMass, IconButton, Segmented, toast, useDock, useDockPanel, usePersistentState, type LengthUnit } from "../../ui";
import type { Document } from "../../doc/types";
import type { OverlayContext } from "../../viewport/types";
import type { RegenBody } from "../../partstudio/regen";
import { bomPartKey } from "@graphicad/ai-core/src/bomRows";
import { partMaterial, studioPart } from "../bomData";
import { isLinked } from "./crossDoc";
import { exportDensity } from "./robotLinks";
import type { Instance, M16 } from "./model";
import { displayName } from "./model";
import { meshMassProps } from "../../massprops/mesh";
import { transformRigid, type V3 } from "../../massprops/rigid";
import { lowestPoints } from "../../massprops/stability";
import { massReport, reportTable, type MassItem, type MassReport } from "../../massprops/report";
import { DownloadMassJson, formatAreaOf, formatInertia, formatVolumeOf, MassReportView } from "../../massprops/MassReportView";
import { CgMarkerLayer } from "../../massprops/cgLayer";
import { why } from "../../partstudio/disabled";

export const ASSEMBLY_MASS_PANEL = "assembly-mass-properties";

const UP: V3 = [0, 0, 1];
/** Vertices this close to the lowest point (mm) touch the ground. */
const CONTACT_TOL = 0.5;

/** One placed instance as a report item, in assembly coordinates; null when it has no solid. */
export function instanceMassItem(doc: Document, inst: Instance, body: RegenBody | undefined, pose: M16, props: Record<string, Record<string, unknown>>): MassItem | null {
  if (!body || body.kind === "surface") return null;
  const linked = isLinked(inst.source);
  const base = linked ? bomPartKey(inst.source as never) : `${inst.source.tab}:${inst.source.part}`;
  const key = inst.source.configuration ? `${base}@${inst.source.configuration}` : base;
  const mergedProps = key !== base ? { ...(props[base] ?? {}), ...(props[key] ?? {}) } : props[base];
  const m = partMaterial(doc, key, mergedProps);
  const own = linked ? {} : studioPart(doc, inst.source.tab, inst.source.part);
  let volume = body.mass?.volume, com: V3 | undefined, unit: number[] | undefined, source: MassItem["source"];
  if (body.mass && body.mass.inertia && body.mass.volume > 0) {
    // Placing the unit-density body: the "mass" is its volume, so the tensor stays mm⁵.
    const placed = transformRigid({ mass: body.mass.volume, com: body.mass.com, inertia: body.mass.inertia }, pose);
    com = placed.com;
    unit = placed.inertia;
    source = "brep";
  } else {
    const p = meshMassProps(body.positions, body.indices ?? null, pose);
    if (!(p.volume > 0)) return null;
    volume ??= p.volume;
    com = p.com;
    unit = p.inertia;
    source = "mesh";
  }
  // A library part without a material weighs its datasheet mass, spread over its volume.
  const lib = (own.density ?? m.density) != null ? null : exportDensity(doc, inst, mergedProps, volume);
  const density = own.density ?? m.density ?? lib?.density ?? undefined;
  const material = m.material || lib?.material || undefined;
  return { id: inst.id, name: displayName(inst.name), ...(material ? { material } : {}), ...(density != null ? { density } : {}), volume, area: body.mass?.area, com, unitInertia: unit, source };
}

export interface AssemblyMassContext {
  doc: Document;
  instances: readonly Instance[];
  bodyOf(inst: Instance): RegenBody | undefined;
  props: Record<string, Record<string, unknown>>;
  selected: ReadonlySet<string>;
  overlay: OverlayContext | null;
  theme: "dark" | "light";
  units: LengthUnit;
  loadingReason: string | null;
}

/** Registers the assembly's Mass properties panel and draws its centre of gravity. */
export function useAssemblyMassPanel(c: AssemblyMassContext) {
  const dock = useDock();
  const open = dock.active === ASSEMBLY_MASS_PANEL;
  const [showMarker, setShowMarker] = usePersistentState<boolean>("assembly.cgMarker", true, (v): v is boolean => typeof v === "boolean");
  const [supportMode, setSupportMode] = useState<"lowest" | "chosen">("lowest");
  const [supports, setSupports] = useState<string[]>([]);
  const live = c.instances.filter((i) => !i.suppressed);
  const chosen = live.filter((i) => c.selected.has(i.id));
  const scope = chosen.length ? chosen : live;
  const supportInsts = supportMode === "chosen" ? live.filter((i) => supports.includes(i.id)) : scope;
  // Recomputed when the panel is open and placed geometry, materials or scope change.
  // Never JSON.stringify(c.doc.tabs) when closed (or across 2,000+ unrelated tabs).
  const key = open && scope.length
    ? JSON.stringify([
        scope.map((i) => [i.id, i.transform, i.source, c.bodyOf(i)?.mass, c.bodyOf(i)?.positions.length]),
        supportMode, supportInsts.map((i) => i.id), c.props,
      ])
    : "";
  const { report, missing } = useMemo((): { report: MassReport | null; missing: number } => {
    if (!scope.length || !open) return { report: null, missing: 0 };
    const items: MassItem[] = [];
    let missing = 0;
    for (const i of scope) {
      const it = instanceMassItem(c.doc, i, c.bodyOf(i), i.transform, c.props);
      if (it) items.push(it);
      else missing++;
    }
    let support: V3[] = [];
    for (const i of supportInsts) {
      const b = c.bodyOf(i);
      if (b && b.kind !== "surface") support.push(...lowestPoints(b.positions, i.transform, UP, CONTACT_TOL));
    }
    // On the lowest points, only those on the ground count: a part's own lowest point may be in the air.
    if (supportMode === "lowest" && support.length) {
      const lo = Math.min(...support.map((p) => p[2]));
      support = support.filter((p) => p[2] <= lo + CONTACT_TOL);
    }
    return { report: massReport(items, { support: support.length ? { support, up: UP } : null }), missing };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, open, c.doc.tabs]);

  const copy = () => {
    if (!report) return;
    const text = reportTable(report, { length: (mm) => formatLength(mm, c.units), volume: (v) => formatVolumeOf(v, c.units), area: (a) => formatAreaOf(a, c.units), mass: formatMass, inertia: formatInertia }, "Instance");
    void navigator.clipboard?.writeText(text).then(
      () => toast({ title: "Mass properties copied", description: "Paste them into a spreadsheet.", tone: "success" }),
      () => toast({ title: "Couldn't copy", description: "The browser didn't allow the clipboard.", tone: "warning" }),
    );
  };

  const supportNames = supports.map((id) => displayName(c.instances.find((i) => i.id === id)?.name ?? "?"));
  const supportControl = (
    <div className="mp-support">
      <Segmented
        size={24} aria-label={phrase("What it stands on")} value={supportMode}
        onValueChange={(v) => setSupportMode(v as "lowest" | "chosen")}
        options={[{ value: "lowest", label: "Lowest points" }, { value: "chosen", label: "Chosen supports" }]}
      />
      {supportMode === "chosen" && (
        <>
          <Button size="sm" variant="secondary" {...why(!chosen.length && "Select the instances it stands on first.")} onClick={() => setSupports(chosen.map((i) => i.id))}>{phrase("Use selected as supports")}</Button>
          <span>{supports.length ? `On ${supportNames.length <= 4 ? supportNames.join(", ") : `${supportNames.length} instances`}` : "Select the wheels or feet, then Use selected."}</span>
        </>
      )}
    </div>
  );

  const render = () => {
    if (c.loadingReason && !report) return <EmptyState size="sm" icon={Scale} title={phrase("Loading parts")} description={c.loadingReason} />;
    if (!report || !report.count) return <EmptyState size="sm" icon={Scale} title={phrase("Nothing to weigh")} description={live.length ? "No instance has a solid part." : "Insert a part to see its mass, centre of mass and inertia."} />;
    const n = chosen.length;
    return (
      <MassReportView
        report={report} units={c.units} itemLabel="Instance" showMarker={showMarker} onShowMarker={setShowMarker}
        scope={<>{n ? `Selected: ${n === 1 ? displayName(chosen[0].name) : `${n} instances`}` : `Whole assembly (${report.count} instances), in assembly coordinates. Select instances to weigh only those.`}{missing > 0 && ` ${missing} without a solid are not counted.`}</>}
        materialHint="Right-click an instance and choose Set material…"
        supportControl={supportControl}
      />
    );
  };
  useDockPanel(
    {
      id: ASSEMBLY_MASS_PANEL, label: "Mass properties", icon: Scale, group: "tab", order: 30,
      description: "Total mass, centre of mass, inertia and principal moments of the assembly or the selection, each instance's share, and whether it tips over.",
      actions: () => (
        <>
          <IconButton size={24} label="Copy as a table" description="Tab-separated, for a spreadsheet: instances, inertia, principal moments and stability" icon={ClipboardCopy} onClick={copy} {...why(!report?.count && "Nothing to copy.")} />
          <DownloadMassJson report={report} name="assembly" />
        </>
      ),
      render,
    },
    [report, showMarker, supportMode, supports.join(","), chosen.length, c.loadingReason, c.units, missing],
  );

  // ------------------------------------------------------------- the marker
  const layer = useRef<CgMarkerLayer | null>(null);
  const [ready, setReady] = useState(0);
  useEffect(() => {
    if (!c.overlay) return;
    layer.current = new CgMarkerLayer(c.overlay);
    setReady((n) => n + 1);
    return () => {
      layer.current?.dispose();
      layer.current = null;
    };
  }, [c.overlay]);
  const draw = open && showMarker && !!report?.com_mm;
  useEffect(() => {
    layer.current?.set(draw && report?.com_mm ? { com: report.com_mm, axes: report.principal?.axes ?? null, label: "CG", stability: report.stability ?? null } : null, c.theme);
  }, [draw, report, c.theme, ready]);
}
