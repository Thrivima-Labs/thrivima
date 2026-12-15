/**
 * The section view of a Component or an Assembly: its state, its dock
 * panel and commands, and what the viewport needs (the planes, the face pick,
 * the live 3D drag arrow, and the badge actions). The section is view state
 * kept in the tab's `section_views` collection (@graphicad/ai-core
 * sectionView.ts), so it is saved with the document, comes back on reload and
 * is one undo step per change; no export reads it. A viewer, who cannot change
 * the document, still gets a section, kept in this session only.
 *
 * Dragging the offset slider or the 3D canvas arrow moves the plane live at
 * 60 FPS and saves once, on release.
 */
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { Slice } from "lucide-react";
import {
  ACTIVE_SECTION, activeSection, DEFAULT_SECTION, describeSection, namedSections, sectionOp, storedSettings,
  type ActiveSection, type SectionSettings,
} from "@graphicad/ai-core";
import { Spinner, toast, useCommands, useDock, useDockPanel } from "../ui";
import type { DocSession } from "../doc/session";
import type { Highlight, PickHit, ViewBody } from "../viewport/types";
import type { SectionView } from "../viewport/section";
import { faceSource, formatSectionOffset, slideSectionOffset, toViewSection } from "./sectionModel";

const SectionPanel = lazy(() => import("./SectionPanel"));

export interface SectionHost {
  session: DocSession;
  tabId: string;
  readOnly: boolean;
  /** What the view draws (a picked face's plane comes from these). */
  bodies: readonly ViewBody[];
  /** The selected parts (Component) or instances (Assembly), by id. */
  selected: readonly string[];
  /** Currently selected face ref (if a single face is selected), so turning Section on snaps straight to it. */
  selectedFace?: { ref: string; body?: string } | null;
  nameOf(id: string): string;
  /** "parts" in a Component, "instances" in an Assembly: the panel's words. */
  scopeNoun: "parts" | "instances";
}

export interface SectionController {
  /** What the viewport draws, or null when the section is off (or paused while picking a flat face). */
  view: SectionView | null;
  /** The section's settings now (live while the offset is dragged), on or off; null before the first. */
  state: ActiveSection | null;
  /** The viewport badge's button: off, keeping the settings. */
  clear(): void;
  /** A flat face is wanted for the plane: the canvas picks faces only. */
  picking: boolean;
  /** Starts or cancels flat-face picking directly from the canvas badge or panel. */
  setPicking(on: boolean): void;
  /** Flips which half of the model is cut away without moving the plane. */
  flipSide(): void;
  /** Live 3D canvas arrow drag callback (`ViewportProps["onSectionSlide"]`). */
  slide(deltaMm: number, phase: "start" | "move" | "end" | "cancel", fine: boolean, mmPerPx: number): void;
  /** Offered each canvas pick while `picking`; true when the section took it. */
  pick(hit: PickHit | null): boolean;
  /** The face the plane came from, while the panel is open. */
  highlights: Highlight[];
}

export interface SectionApi {
  host: SectionHost;
  state: ActiveSection | null;
  named: { id: string; name: string; settings: SectionSettings }[];
  picking: boolean;
  setPicking(on: boolean): void;
  /** Saves (one undo step) unless `live`, which only moves what is drawn until the next save. */
  change(next: ActiveSection, label: string, live?: boolean): void;
  saveNamed(name: string): void;
  applyNamed(id: string): void;
  deleteNamed(id: string): void;
}

const newId = () => `section_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function useSectionView(host: SectionHost): SectionController {
  const dock = useDock();
  const tab = host.session.doc().tabs[host.tabId];
  const stored = tab ? activeSection(tab) : null;
  const named = tab ? namedSections(tab) : [];
  // A viewer's section lives here; nobody else's does.
  const [local, setLocal] = useState<ActiveSection | null>(null);
  const [live, setLive] = useState<ActiveSection | null>(null);
  const [picking, setPicking] = useState(false);
  const state = live ?? (host.readOnly ? (local ?? stored) : stored);
  const stateRef = useRef<ActiveSection | null>(state);
  stateRef.current = state;
  const slideBase = useRef<ActiveSection | null>(null);

  const save = (op: Parameters<DocSession["apply"]>[0], label: string) => {
    if (host.readOnly) return false;
    return host.session.apply(op, { label });
  };
  const change = (next: ActiveSection, label: string, isLive = false) => {
    if (isLive) return setLive(next);
    setLive(null);
    if (host.readOnly) return setLocal(next);
    save(sectionOp(host.tabId, ACTIVE_SECTION, { ...storedSettings(next), on: next.on }), label);
  };
  const api: SectionApi = {
    host,
    state,
    named,
    picking,
    setPicking,
    change,
    saveNamed(name) {
      const s = state ?? { ...DEFAULT_SECTION, on: false };
      const same = named.find((n) => n.name.toLowerCase() === name.toLowerCase());
      save(sectionOp(host.tabId, same?.id ?? newId(), { name, settings: storedSettings(s) }), `${same ? "Updated" : "Saved"} section view ${name}`);
    },
    applyNamed(id) {
      const n = named.find((x) => x.id === id);
      if (n) change({ ...n.settings, on: true }, `Applied section view ${n.name}`);
    },
    deleteNamed(id) {
      const n = named.find((x) => x.id === id);
      if (n) save(sectionOp(host.tabId, id, null), `Deleted section view ${n.name}`);
    },
  };

  const bodyIds = host.bodies.filter((b) => !b.ghost).map((b) => b.id);
  const viewKey = (picking ? "picking" : JSON.stringify(state)) + "|" + bodyIds.join(",");
  // While picking a flat face, pause clipping so every outer face of the model is visible and clickable.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const view = useMemo(() => (picking ? null : toViewSection(state, bodyIds)), [viewKey]);

  const on = !!state?.on;
  const toggle = () => {
    if (on) {
      setPicking(false);
      change({ ...(state ?? DEFAULT_SECTION), on: false }, "Section view off");
      return;
    }
    // If the user already selected a flat face, place the section plane straight onto it.
    const sf = host.selectedFace;
    if (sf) {
      const body = sf.body
        ? host.bodies.find((b) => b.id === sf.body)
        : host.bodies.find((b) => b.faces?.some((fc) => fc.ref === sf.ref));
      const f = faceSource(body, sf.ref);
      if (f) {
        const bId = sf.body ?? body?.id;
        const next: ActiveSection = {
          ...(state ?? DEFAULT_SECTION),
          on: true,
          source: { kind: "face", ref: sf.ref, ...(bId ? { body: bId } : {}), origin: f.origin, normal: f.normal },
          offset: 0,
          flip: false,
          keep_other: false,
        };
        change(next, `Section on a face of ${bId ? host.nameOf(bId) : "the model"}`);
        return;
      }
    }
    change({ ...(state ?? DEFAULT_SECTION), on: true }, describeSection(state ?? DEFAULT_SECTION));
  };

  const flipSide = () => {
    const cur = stateRef.current;
    if (!cur?.on) return;
    const next: ActiveSection = { ...cur, keep_other: !cur.keep_other };
    change(next, next.keep_other ? "Section keeps the other side" : "Section keeps the near side");
  };

  const slide = (deltaMm: number, phase: "start" | "move" | "end" | "cancel", fine: boolean, mmPerPx: number) => {
    if (phase === "start") {
      const cur = stateRef.current;
      slideBase.current = cur?.on ? cur : null;
      return;
    }
    const base = slideBase.current;
    if (phase === "cancel" || !base) {
      slideBase.current = null;
      setLive(null);
      return;
    }
    const offset = slideSectionOffset(base, deltaMm, mmPerPx, fine);
    const next: ActiveSection = { ...base, offset };
    if (phase === "move") {
      change(next, "", true);
      return;
    }
    slideBase.current = null;
    change(next, `Section offset ${formatSectionOffset(offset)}`, false);
  };

  const stateKey = JSON.stringify(state);
  const namedKey = JSON.stringify(named);
  useDockPanel(
    {
      id: "section", label: "Section", icon: Slice, group: "tab", order: 44,
      badge: () => (on ? 1 : null),
      badgeLabel: () => "Section view on",
      description: "Cut the view with a plane: pick a face or an axis, drag the 3D arrow or move the offset, fill and hatch the cut faces, and save named section views. Nothing in the model changes.",
      render: () => <Suspense fallback={<Spinner size={12} label="Loading the section panel" />}><SectionPanel api={api} /></Suspense>,
    },
    [stateKey, namedKey, picking, host.readOnly, bodyIds.join(","), host.selected.join(",")],
  );
  useCommands(
    "tab",
    [
      { id: "panel.section", label: "Section view", group: "panel", icon: Slice, keywords: ["section", "clip", "cut", "cross section", "clipping plane", "cutaway"], description: "Open the Section panel: cut the view with a plane and fill the cut faces", run: () => dock.toggle("section") },
      {
        id: "view.section", label: on ? "Turn the section view off" : "Turn the section view on", group: "view", icon: Slice,
        keywords: ["section", "clip", "cut"],
        description: on ? "Show the whole model again; the section's settings are kept" : "Cut the view with the section plane (on a selected flat face, or along X)",
        run: toggle,
      },
    ],
    [on, stateKey, host.selectedFace?.ref, host.selectedFace?.body],
  );
  useCommands("dialog", picking ? [
    { id: "section.pick.cancel", label: "Cancel", group: "edit", shortcut: "Escape", run: () => setPicking(false) },
  ] : [], [picking]);

  const pick = (hit: PickHit | null): boolean => {
    if (!picking) return false;
    if (!hit || hit.kind !== "face") return true;
    const body = host.bodies.find((b) => b.id === hit.body);
    const f = faceSource(body, hit.ref);
    if (!f) {
      toast({ title: "Pick a flat face", description: "A section plane lies on a flat face; that one is curved.", tone: "warning" });
      return true;
    }
    setPicking(false);
    const next: ActiveSection = {
      ...(state ?? DEFAULT_SECTION),
      on: true,
      source: { kind: "face", ref: hit.ref, ...(hit.body ? { body: hit.body } : {}), origin: f.origin, normal: f.normal },
      offset: 0,
      flip: false,
      keep_other: false,
    };
    change(next, `Section on a face of ${hit.body ? host.nameOf(hit.body) : "the model"}`);
    return true;
  };

  const panelOpen = dock.active === "section";
  const highlights = useMemo<Highlight[]>(
    () => (panelOpen && state?.source.kind === "face" ? [{ refs: [state.source.ref], style: "reference" }] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panelOpen, state?.source.kind === "face" ? state.source.ref : null],
  );

  return {
    view,
    state,
    clear: () => {
      setPicking(false);
      if (state) change({ ...state, on: false }, "Section view off");
    },
    picking,
    setPicking,
    flipSide,
    slide,
    pick,
    highlights,
  };
}
