/**
 * The card a new Drawing tab opens with (DT-18): pick a Component (or an
 * empty sheet), a part and a sheet, and get standard views. Components
 * without a solid part are listed but off, saying so, and the card sits in
 * the middle of the tab at every size.
 */
import { phrase } from "../i18n";
import { FilePlus2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { RegenResult } from "../partstudio/regen";
import { Button, Field, RadioCards, Segmented, Select, plural, type RadioCardOption } from "../ui";
import { AssemblyTab, DrawingTab as DrawingGlyph, OpenScadTab, Part, PartStudioTab } from "../ui/icons/cad/core";
import { offWhen } from "../tabs/offWhen";
import { SIZES, sizeLabel, type SourceRef } from "./model";

const EMPTY = "__empty";
const ALL = "__all";

/** "offline": the tab has no geometry here (a Component in local mode); `message` says why. */
type Parts = { id: string; name?: string }[] | "loading" | "failed" | { offline: string };
const isOffline = (p: Parts | undefined): p is { offline: string } => typeof p === "object" && !Array.isArray(p);

export function NewDrawing({ partTabs, assemblyTabs = [], partsVersion, regenFor, readOnly, onCreate, docId }: {
  docId: string;
  partTabs: { id: string; name: string; kind?: { type: string } }[];
  /** Assembly tabs and how many instances each places; they are drawn as assembled, so nothing is regenerated here. */
  assemblyTabs?: { id: string; name: string; parts: number }[];
  /** Changes whenever a Component changes, so its parts are listed again. */
  partsVersion?: string;
  regenFor: (t: string) => Promise<RegenResult>;
  readOnly: boolean;
  onCreate: (source: SourceRef | null, size: string, standard: "iso" | "ansi") => void;
}) {
  const [parts, setParts] = useState<Record<string, Parts>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [part, setPart] = useState(ALL);
  const [size, setSize] = useState("a3");
  const [standard, setStandard] = useState<"iso" | "ansi">("iso");
  const tabIds = partTabs.map((t) => t.id).join(",");

  // Every Component's solids, so the ones without any can say so before they are picked.
  useEffect(() => {
    let alive = true;
    for (const id of tabIds ? tabIds.split(",") : []) {
      regenFor(id).then(
        (r) => alive && setParts((m) => ({ ...m, [id]: r.offline ? { offline: r.message ?? "Needs a Thrivima server" } : r.bodies.filter((b) => b.kind !== "surface").map((b) => ({ id: b.id, name: b.name })) })),
        () => alive && setParts((m) => ({ ...m, [id]: "failed" })),
      );
    }
    return () => {
      alive = false;
    };
  }, [tabIds, partsVersion, regenFor]);

  const solidsOf = (id: string) => {
    const p = parts[id];
    return Array.isArray(p) ? p : null;
  };
  // The first Component with a solid, until the user picks; an empty sheet when none has one.
  const isAssembly = (id: string) => assemblyTabs.some((a) => a.id === id);
  const tab =
    (chosen && (chosen === EMPTY || isAssembly(chosen) || solidsOf(chosen)?.length !== 0) ? chosen : null) ??
    partTabs.find((t) => solidsOf(t.id)?.length)?.id ??
    partTabs.find((t) => solidsOf(t.id) == null && parts[t.id] !== "failed" && !isOffline(parts[t.id]))?.id ??
    EMPTY;
  const bodies = isAssembly(tab) ? [] : (solidsOf(tab) ?? []);

  const options: RadioCardOption[] = [
    ...partTabs.map((t): RadioCardOption => {
      const p = parts[t.id];
      const none = Array.isArray(p) && !p.length;
      const offline = isOffline(p) ? p.offline : null;
      const scad = t.kind?.type === "scad";
      return {
        value: t.id,
        label: t.name,
        icon: scad ? OpenScadTab : PartStudioTab,
        description: offline ? "Needs a Thrivima server" : p === "failed" ? (scad ? "Could not evaluate it; open it to see why" : "Could not list its parts; open it to see why") : Array.isArray(p) ? plural(p.length, scad ? "object" : "part", scad ? "objects" : "parts") : "Finding parts…",
        disabled: none || !!offline || readOnly,
        disabledReason: offline ?? (none ? "No solid parts yet. Model a solid in it first." : undefined),
        data: { "data-kind": "part-studio" },
      };
    }),
    ...assemblyTabs.map((t): RadioCardOption => ({
      value: t.id,
      label: t.name,
      icon: AssemblyTab,
      description: t.parts ? `Assembly, ${plural(t.parts, "part", "parts")} where placed` : "Assembly with no parts yet",
      disabled: !t.parts || readOnly,
      disabledReason: t.parts ? undefined : "Insert a part in the assembly first.",
      data: { "data-kind": "assembly" },
    })),
    { value: EMPTY, label: "Empty sheet", icon: FilePlus2, description: "Place views later with Standard views", disabled: readOnly, data: { "data-kind": "empty" } },
  ];
  const reason = readOnly ? "You can view this document but not change it." : null;
  const noSolids = !assemblyTabs.some((a) => a.parts) && partTabs.length > 0 && partTabs.every((t) => solidsOf(t.id)?.length === 0 || isOffline(parts[t.id]));

  return (
    <div className="new-drawing dt-new">
      <form
        className="card dt-new-card"
        aria-labelledby="dt-new-title"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason) return;
          onCreate(tab !== EMPTY ? { document: docId, tab, part: part === ALL ? null : part } : null, size, standard);
        }}
      >
        <header className="dt-new-head">
          <span className="dt-new-icon" aria-hidden="true">
            <DrawingGlyph size={24} />
          </span>
          <div className="dt-new-title">
            <h2 id="dt-new-title">{phrase("New drawing")}</h2>
            <p className="dt-note">{phrase("Thrivima lays out the front, top, side and isometric views of a part or an assembly at a standard scale.")}</p>
          </div>
        </header>
        <RadioCards label="Views of" options={options} value={tab} onValueChange={(v) => { setChosen(v); setPart(ALL); }} className="dt-new-sources" />
        {noSolids && <p className="dt-note" role="status">{phrase("None of the Components has a solid part yet. Start with an empty sheet, or model a part first.")}</p>}
        {tab !== EMPTY && bodies.length > 1 && (
          <Field label="Part">
            <Select size={32} disabled={readOnly} value={part}
              options={[{ value: ALL, label: `All parts (${bodies.length})` }, ...bodies.map((b) => ({ value: b.id, label: b.name ?? "Unnamed part", icon: Part }))]}
              onValueChange={setPart} />
          </Field>
        )}
        <div className="dt-new-row">
          <Field label="Standard" hint={standard === "ansi" ? "Third angle, ASME Y14" : "First angle, ISO 128"}>
            <Segmented
              aria-label={phrase("Standard")}
              size={32}
              fullWidth
              value={standard}
              options={[{ value: "iso", label: "ISO" }, { value: "ansi", label: "ANSI" }]}
              onValueChange={(v) => { const s = v as "iso" | "ansi"; setStandard(s); setSize(s === "ansi" ? "ansi_b" : "a3"); }}
              disabled={readOnly}
            />
          </Field>
          <Field label="Sheet size">
            <Select size={32} disabled={readOnly} value={size} options={SIZES.map((s) => ({ value: s, label: sizeLabel(s) }))} onValueChange={setSize} />
          </Field>
        </div>
        <Button type="submit" variant="primary" size="lg" {...offWhen(reason)}>
          {phrase("Create drawing")}
        </Button>
      </form>
    </div>
  );
}
