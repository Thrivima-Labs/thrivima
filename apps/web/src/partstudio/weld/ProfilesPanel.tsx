/**
 * The weldment profile library (R7-C), loaded when first opened: the
 * standard families and sizes a Frame offers (from the gc-core catalogue),
 * and this Component's own profiles, which a user makes from a closed
 * sketch region and which then follow that sketch. Adding and deleting run
 * the agents' add_profile and delete_profile tools (ai-core weld.ts), so the
 * checks, the stored entry and the "used by a frame" rule are one code path.
 *
 * Modelled on SolidWorks' weldment profile library (standard and custom
 * profiles, a custom one being a sketch saved as a library feature). Unlike
 * SolidWorks, a custom profile stays linked to its sketch rather than being a
 * frozen copy.
 */
import { phrase } from "../../i18n";
import { libraryProfiles, profileFamilies, weldTools } from "@graphicad/ai-core/src/weld";
import type { EngineHost, ToolResult } from "@graphicad/ai-core";
import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { Document, Op, PartStudio } from "../../doc/types";
import { orderedFeatures } from "../../doc/types";
import { local } from "../../kernel/local";
import { Badge, Button, Field, FloatingPanel, IconButton, Input, Select, toast } from "../../ui";
import { catalog } from "../catalog";
import { VIEW_ONLY, why } from "../disabled";
import { ProfileLibrary } from "./icons";
import "./weld.css";

export interface ProfilesPanelProps {
  ps: PartStudio;
  tabId: string;
  doc: Document;
  readOnly: boolean;
  selection: string[];
  describe(ref: string): string;
  apply(op: Op, label?: string): boolean;
  /** Opens a new Frame with this profile (family and size, or a library profile). */
  onUse?(params: Record<string, string>): void;
  onClose(): void;
}

/** The engine tools the panel runs, on the Component as it is now. */
function tools(p: ProfilesPanelProps) {
  const host = {
    doc: () => p.doc,
    tabId: () => p.tabId,
    catalog: () => catalog(),
    regen: () => null,
    regions: (s: unknown, construction: string[]) => local.sketchRegions(s, construction),
  } as unknown as EngineHost;
  const commit = async (op: Op, change: { label: string }): Promise<ToolResult> => (p.apply(op, change.label) ? { ok: true } : { ok: false, error: "The change was refused; try again." });
  return new Map(weldTools(host, commit as never).map((t) => [t.name, t] as const));
}

/** Families whose size and wall the Frame dialog takes as numbers (R6). */
const TYPED = new Set(["square_tube", "round_tube", "angle"]);

/** Frames that use a library profile (the delete_profile tool refuses while any does). */
const usersOf = (ps: PartStudio, name: string) =>
  orderedFeatures(ps).filter((f) => f.kind === "frame" && f.params.profile?.v === "custom" && f.params.custom_profile?.v === name);

export default function ProfilesPanel(p: ProfilesPanelProps) {
  const families = useMemo(() => profileFamilies(catalog() as never), []);
  const standard = families.filter((f) => f.profile !== "custom");
  const [family, setFamily] = useState(standard[0]?.profile ?? "");
  const fam = standard.find((f) => f.profile === family);
  const [size, setSize] = useState<string | null>(null);
  const shownSize = size && fam?.sizes?.includes(size) ? size : fam?.default_size ?? fam?.sizes?.[0] ?? null;
  const library = libraryProfiles(p.ps as never);
  // Closed regions of the studio's sketches: picked here, or by selecting one in the canvas (which wins).
  const regions = useMemo(() => sketchRegions(p.ps), [p.ps]);
  const selected = p.selection.find((r) => r.startsWith("region:"));
  const [picked, setPicked] = useState<string | null>(null);
  const region = selected ?? (picked && regions.includes(picked) ? picked : undefined);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const replaces = library.some((l) => l.name === name.trim());

  const run = async (tool: string, args: Record<string, unknown>) => {
    const t = tools(p).get(tool);
    if (!t) return { ok: false, error: "This tool is missing." } as ToolResult;
    return t.run(args);
  };
  const addReason = p.readOnly ? VIEW_ONLY : !region ? (regions.length ? "Pick a sketch region first, here or in the canvas." : "Sketch a closed outline first: its region becomes the profile.") : !name.trim() ? "Type a name for the profile first." : null;
  const add = async () => {
    if (addReason || busy) return;
    setBusy(true);
    const res = await run("add_profile", { name: name.trim(), region });
    setBusy(false);
    if (!res.ok) return setError(String(res.error ?? "The profile could not be added."));
    setError(null);
    toast({ title: `${replaces ? "Changed" : "Added"} profile ${name.trim()}`, description: "Frames can use it now: Profile → Library profile." });
    setName("");
  };
  const remove = async (n: string) => {
    const res = await run("delete_profile", { name: n });
    if (!res.ok) toast({ tone: "warning", title: `${n} wasn't removed`, description: String(res.error ?? "") });
    else toast({ title: `Removed profile ${n}`, description: "Undo brings it back." });
  };

  return (
    <FloatingPanel className="ps-dialog ps-weld-profiles" persistKey="partstudio.profiles" title={phrase("Profiles")} icon={ProfileLibrary} onDone={p.onClose} onCancel={p.onClose} width={400}>
      <section className="ps-weld-section" aria-labelledby="ps-weld-std">
        <h3 id="ps-weld-std" className="ps-weld-h">{phrase("Standard")}</h3>
        <div className="ps-weld-row">
          <Field label="Family" htmlFor="ps-weld-family" className="ps-weld-grow">
            <Select id="ps-weld-family" size={28} value={family} options={standard.map((f) => ({ value: f.profile, label: f.label }))} onValueChange={(v) => { setFamily(v); setSize(null); }} />
          </Field>
          {fam?.sizes && shownSize && (
            <Field label="Size" htmlFor="ps-weld-size" className="ps-weld-size">
              <Select id="ps-weld-size" size={28} value={shownSize} options={fam.sizes.map((s) => ({ value: s, label: s.replace(/(\d)x(\d)/g, "$1 × $2") }))} onValueChange={setSize} />
            </Field>
          )}
        </div>
        <p className="ps-weld-note">
          {fam?.sizes ? `${fam.sizes.length} sizes.` : fam && TYPED.has(fam.profile) ? "Size and wall typed in the Frame dialog." : fam ? "One standard size." : ""}
          {fam && countFrames(p.ps, fam.profile) > 0 && ` Used by ${countFrames(p.ps, fam.profile)} frame${countFrames(p.ps, fam.profile) === 1 ? "" : "s"} here.`}
        </p>
        {p.onUse && fam && (
          <Button size="sm" variant="secondary" icon={Plus} {...why(p.readOnly && VIEW_ONLY)} onClick={() => p.onUse!({ profile: fam.profile, ...(fam.size_param && shownSize ? { [fam.size_param]: shownSize } : {}) })}>
            {phrase("New frame with")} {shownSize ? `${fam.label.replace(/ \(.*\)$/, "")} ${shownSize.replace(/(\d)x(\d)/g, "$1 × $2")}` : fam.label}
          </Button>
        )}
      </section>

      <section className="ps-weld-section" aria-labelledby="ps-weld-lib">
        <h3 id="ps-weld-lib" className="ps-weld-h">
          {phrase("This Component")} <Badge size="sm">{library.length}</Badge>
        </h3>
        {library.length === 0 ? (
          <p className="ps-weld-note">{phrase("No profiles of your own yet. Sketch a closed outline at the origin, select its region, then add it below.")}</p>
        ) : (
          <ul className="ps-weld-list" aria-label={phrase("Library profiles")}>
            {library.map((l) => {
              const users = usersOf(p.ps, l.name);
              const delWhy = p.readOnly ? VIEW_ONLY : users.length ? `${l.name} is used by ${users.map((f) => f.name).join(", ")}; change their profile first.` : null;
              return (
                <li key={l.name} className="ps-weld-item">
                  <span className="ps-weld-item-main">
                    <span className="ps-weld-item-name">{l.name}</span>
                    <span className="ps-weld-item-sub">
                      {l.loops.length === 1 ? "1 loop" : `${l.loops.length} loops`}
                      {l.region ? ` · follows ${p.describe(l.region)}` : ""}
                      {users.length ? ` · used by ${users.map((f) => f.name).join(", ")}` : ""}
                    </span>
                  </span>
                  {p.onUse && <Button size="sm" variant="ghost" {...why(p.readOnly && VIEW_ONLY)} onClick={() => p.onUse!({ profile: "custom", custom_profile: l.name })}>{phrase("Use")}</Button>}
                  <IconButton size={24} icon={Trash2} label={`Remove ${l.name}`} {...why(delWhy)} onClick={() => void remove(l.name)} />
                </li>
              );
            })}
          </ul>
        )}
        <form
          className="ps-weld-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Field label="Sketch region" htmlFor="ps-weld-region" hint={selected ? "The region selected in the canvas." : "Or select a region in the canvas."}>
            <Select id="ps-weld-region" size={28} value={region ?? ""} placeholder={regions.length ? "Pick a region" : "No closed sketch regions"} disabled={p.readOnly || !regions.length}
              options={regions.map((r) => ({ value: r, label: p.describe(r) }))} onValueChange={(v) => setPicked(v)} />
          </Field>
          <Field label="Name" htmlFor="ps-weld-name" error={error ?? undefined} hint={replaces ? "Replaces the profile of this name; frames using it follow." : undefined}>
            <Input id="ps-weld-name" size={28} value={name} placeholder="e.g. Bracket rail" disabled={p.readOnly} onChange={(e) => { setName(e.target.value); setError(null); }} />
          </Field>
          <Button type="submit" size="sm" variant="primary" icon={Plus} loading={busy} {...why(addReason)}>
            {phrase("Add profile")}
          </Button>
        </form>
      </section>
    </FloatingPanel>
  );
}

function countFrames(ps: PartStudio, profile: string): number {
  return orderedFeatures(ps).filter((f) => f.kind === "frame" && !f.suppressed && (f.params.profile?.v ?? "2020") === profile).length;
}

/** Region refs of every sketch's closed regions, in tree order (what add_profile's region takes). */
function sketchRegions(ps: PartStudio): string[] {
  const out: string[] = [];
  for (const f of orderedFeatures(ps)) {
    if (f.kind !== "sketch" || f.suppressed) continue;
    const g = f.params.geometry?.t === "json" ? (f.params.geometry.v as Record<string, unknown>) : {};
    const construction = f.params.construction?.t === "json" && Array.isArray(f.params.construction.v) ? (f.params.construction.v as string[]) : [];
    const sk = { points: g.points ?? [], entities: g.entities ?? [], constraints: g.constraints ?? [] };
    try {
      for (const r of local.sketchRegions<{ id: string }[]>(sk, construction)) out.push(`region:${f.id}:${r.id}`);
    } catch {
      // A sketch the solver can't read has no regions to offer.
    }
  }
  return out;
}
