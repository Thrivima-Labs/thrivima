/**
 * Where an assembly instance's part comes from, and moving it to another
 * version or part: the Source submenu of the instance's
 * right-click menu, the Source dock panel, and the "Update available" badge
 * of an instance pinned to an older version of its document.
 *
 * A switch is checked before it is saved: the part must exist in the version
 * chosen and the document must be readable, else nothing changes and the panel
 * says why. After it is saved the linked parts reload (crossDoc.reloadLinked),
 * the assembly solves again, and when the part changed size the panel names
 * the mates the solver no longer satisfies instead of leaving the user to
 * notice parts that moved.
 */
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { ArrowUpCircle, ExternalLink, FileBox, History, Link2 } from "lucide-react";
import { api } from "../../api/http";
import type { Branch, Version } from "../../api/types";
import type { DocSession } from "../../doc/session";
import type { Op } from "../../doc/types";
import type { RegenBody, RegenResult } from "../../partstudio/regen";
import { useRoute } from "../../shell/router";
import { Spinner, toast, useDock, useDockPanel, type MenuItem } from "../../ui";
import {
  BRANCH_PIN, isLinked, linkedDocument, loadLinked, reloadLinked, relinkedTo, repinned, sizeChange, sourceState, switchProblem, versionLabel,
  type LinkVersion, type PartSource, type SourceState, type SwitchProblem,
} from "./crossDoc";
import { boxOf, IDENT, type Instance } from "./model";
import { offWhen } from "../offWhen";

const SourcePanel = lazy(() => import("./SourcePanel"));
// check-ui-allow glyph-icon: the multiplication sign of a size, not an icon
const TIMES = "×";

/** A linked document's versions and branches, or why they cannot be read. */
export type DocVersions = { versions: Version[]; branches: Branch[] } | { error: string };

const cache = new Map<string, Promise<DocVersions>>();
const TTL_MS = 30_000;
const fetchedAt = new Map<string, number>();

/** Versions and branches of a document (cached for a while: a new version shows on the next look). */
export function docVersions(id: string, fresh = false): Promise<DocVersions> {
  if (fresh || Date.now() - (fetchedAt.get(id) ?? 0) > TTL_MS) cache.delete(id);
  let p = cache.get(id);
  if (!p) {
    fetchedAt.set(id, Date.now());
    p = Promise.all([
      api<Version[]>("GET", `/documents/${encodeURIComponent(id)}/versions`),
      api<Branch[]>("GET", `/documents/${encodeURIComponent(id)}/branches`).catch(() => [] as Branch[]),
    ]).then(([versions, branches]): DocVersions => ({ versions, branches }), (e: unknown): DocVersions => ({ error: e instanceof Error ? e.message : String(e) }));
    cache.set(id, p);
  }
  return p;
}

export interface SourceHost {
  session: DocSession;
  tabId: string;
  readOnly: boolean;
  instances: readonly Instance[];
  selected: readonly string[];
  /** The instance's part as loaded now (null while it loads or when it could not be). */
  bodyOf(inst: Instance): RegenBody | null;
  /** This document's Components rebuilt (Relink to one of its parts). */
  regenOwn(tab: string): Promise<RegenResult>;
  /** Mates on the instance the last solve does not satisfy. */
  matesAtFault(instance: string): string[];
  nameOf(id: string): string;
}

/** What the last switch did, for the panel: the size change and the mates it broke. */
export interface SwitchReport {
  instance: string;
  to: string;
  size: { before: number[]; after: number[] } | null;
  mates: string[];
  checked: boolean;
}

export interface SourceApi {
  host: SourceHost;
  target: Instance | null;
  versions: DocVersions | null;
  state: SourceState | null;
  busy: string | null;
  problem: SwitchProblem | null;
  report: SwitchReport | null;
  /** Repin to a version id, `branch:<name>`, or null (the workspace). */
  switchTo(version: string | null): Promise<void>;
  relink(to: { document: string; tab: string; part: string; version: string | null; document_name?: string }): Promise<void>;
  openSource(): void;
  relinkOpen: boolean;
  setRelinkOpen(on: boolean): void;
}

export interface SourceController {
  menu(inst: Instance): MenuItem | null;
  /** True when a newer version of the instance's document exists than the one it pins. */
  updateAvailable(inst: Instance): boolean;
  update(inst: Instance): void;
}

const docName = (s: PartSource, own: string) => (isLinked(s) ? s.document_name || "another document" : own);

export function useInstanceSource(host: SourceHost): SourceController {
  const dock = useDock();
  const [route, go] = useRoute();
  const doc = host.session.doc();
  const [targetId, setTargetId] = useState<string | null>(null);
  const [byDoc, setByDoc] = useState<Record<string, DocVersions>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<SwitchProblem | null>(null);
  const [pending, setPending] = useState<{ instance: string; key: string; before: { min: number[]; max: number[] } | null; to: string } | null>(null);
  const [report, setReport] = useState<SwitchReport | null>(null);
  const [relinkOpen, setRelinkOpen] = useState(false);

  const linkedDocs = useMemo(() => [...new Set(host.instances.filter((i) => isLinked(i.source)).map((i) => i.source.document!))], [host.instances]);
  useEffect(() => {
    let alive = true;
    for (const d of linkedDocs) void docVersions(d).then((v) => alive && setByDoc((m) => (m[d] === v ? m : { ...m, [d]: v })));
    return () => {
      alive = false;
    };
  }, [linkedDocs.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const versionsOf = (s: PartSource): LinkVersion[] | null => {
    const v = isLinked(s) ? byDoc[s.document!] : undefined;
    return v && "versions" in v ? v.versions : null;
  };
  const target = host.instances.find((i) => i.id === targetId) ?? host.instances.find((i) => i.id === host.selected[0]) ?? null;
  const state = target ? sourceState(target.source, versionsOf(target.source)) : null;

  const save = (inst: Instance, next: Instance, label: string) => {
    const op = { op: "set_entry", tab: host.tabId, collection: "instances", id: inst.id, value: next } as unknown as Op;
    return host.session.apply(op, { label });
  };
  const box = (inst: Instance) => {
    const b = host.bodyOf(inst);
    return b ? boxOf(b.positions, IDENT) : null;
  };
  const vName = (s: PartSource, v: string | null) => versionLabel(versionsOf(s) ?? [], v);

  /** Repins after checking the part is there; false (and `problem` set) when it is not. */
  const switchInstance = async (inst: Instance, version: string | null): Promise<boolean> => {
    if (host.readOnly || !isLinked(inst.source)) return false;
    const name = docName(inst.source, doc.name);
    const next = repinned(inst, version);
    setProblem(null);
    setBusy(`Checking ${vName(inst.source, version)} of ${name}…`);
    // Asked again, so a branch or the workspace is read as it is now.
    reloadLinked(inst.source.document);
    const r = await loadLinked(next.source);
    setBusy(null);
    const p = switchProblem(r, inst.source.part, name, vName(inst.source, version));
    if (p) {
      setProblem(p);
      return false;
    }
    const before = box(inst);
    if (!save(inst, next, `${host.nameOf(inst.id)}: ${version ? (version.startsWith(BRANCH_PIN) ? `following ${version.slice(BRANCH_PIN.length)}` : `pinned to ${vName(inst.source, version)}`) : "following the workspace"}`)) return false;
    setPending({ instance: inst.id, key: JSON.stringify(next.source), before, to: vName(inst.source, version) });
    setReport(null);
    return true;
  };

  // After a switch: once the new part is in and the assembly solved, say what changed.
  const targetBody = pending ? host.instances.find((i) => i.id === pending.instance) : undefined;
  const loaded = targetBody && JSON.stringify(targetBody.source) === pending?.key ? host.bodyOf(targetBody) : null;
  const atFault = pending ? host.matesAtFault(pending.instance) : [];
  useEffect(() => {
    if (!pending || !targetBody || !loaded) return;
    // One frame for the solve the new geometry starts.
    const t = setTimeout(() => {
      const size = sizeChange(pending.before, boxOf(loaded.positions, IDENT));
      const mates = size ? atFault : [];
      setReport({ instance: pending.instance, to: pending.to, size, mates, checked: true });
      if (mates.length) toast({ tone: "warning", title: `${host.nameOf(pending.instance)} changed size`, description: `These mates no longer hold: ${mates.join(", ")}. Parts were not moved to hide it; edit the mates or switch back.` });
      else if (size) toast({ title: `${host.nameOf(pending.instance)} changed size`, description: `Now ${size.after.map((v) => Math.round(v * 100) / 100).join(` ${TIMES} `)} mm; its mates still hold.` });
      setPending(null);
    }, 300);
    return () => clearTimeout(t);
  }, [pending, loaded, atFault.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const apiObj: SourceApi = {
    host, target,
    versions: target && isLinked(target.source) ? byDoc[target.source.document!] ?? null : null,
    state, busy, problem, report: report && report.instance === target?.id ? report : null,
    relinkOpen, setRelinkOpen,
    async switchTo(version) {
      if (target) await switchInstance(target, version);
    },
    async relink(to) {
      if (!target || host.readOnly) return;
      const own = to.document === doc.id;
      const nextInst = relinkedTo(target, { ...to, own });
      setProblem(null);
      if (!own) {
        setBusy(`Checking ${to.document_name ?? "the document"}…`);
        const r = await loadLinked(nextInst.source);
        setBusy(null);
        const p = switchProblem(r, to.part, to.document_name ?? "the document", versionLabel([], to.version));
        if (p) return setProblem(p);
      }
      const before = box(target);
      if (save(target, nextInst, `${host.nameOf(target.id)}: relinked to ${own ? "a part of this document" : to.document_name ?? "another document"}`)) {
        setPending({ instance: target.id, key: JSON.stringify(nextInst.source), before, to: own ? "this document" : to.document_name ?? "" });
        setReport(null);
        setRelinkOpen(false);
      }
    },
    openSource() {
      if (target) openSourceFor(target);
    },
  };
  function openSourceFor(t: Instance) {
    const s = t.source;
    const branch = isLinked(s) ? (s.version?.startsWith(BRANCH_PIN) ? s.version.slice(BRANCH_PIN.length) : "main") : route[2] ?? "main";
    go(`d/${encodeURIComponent(isLinked(s) ? s.document! : route[1] ?? doc.id)}/${encodeURIComponent(branch)}/${encodeURIComponent(s.tab)}`);
  }

  const key = JSON.stringify([target?.id, target?.source, byDoc[target?.source.document ?? ""] ? 1 : 0, busy, problem, apiObj.report, relinkOpen, host.readOnly]);
  useDockPanel(
    host.instances.length
      ? {
          id: "instance-source", label: "Source", icon: FileBox, group: "tab", order: 47,
          badge: () => host.instances.filter((i) => sourceState(i.source, versionsOf(i.source)).updateAvailable).length || null,
          badgeLabel: (n) => `${n} instance${n === 1 ? "" : "s"} with a newer version`,
          description: "Where the selected instance's part comes from: its document, Component and part, the version it is pinned to, and switching, updating or relinking it.",
          render: () => <Suspense fallback={<Spinner size={12} label="Loading the source panel" />}><SourcePanel api={apiObj} /></Suspense>,
        }
      : null,
    [key, JSON.stringify(byDoc).length],
  );

  const openPanel = (inst: Instance, relinking = false) => {
    setTargetId(inst.id);
    setProblem(null);
    setRelinkOpen(relinking);
    dock.open("instance-source");
  };

  return {
    menu(inst) {
      const s = inst.source;
      const st = sourceState(s, versionsOf(s));
      const ro = host.readOnly ? "View only: you can't change this document." : null;
      const linked = isLinked(s);
      const tabName = linked ? s.tab : doc.tabs[s.tab]?.name ?? s.tab;
      const items: MenuItem[] = [
        { kind: "header", title: docName(s, `${doc.name} (this document)`), subtitle: `${tabName} · ${st.label}` },
        { id: "source.open", label: "Open source document", icon: ExternalLink, onSelect: () => (setTargetId(inst.id), openSourceFor(inst)) },
        {
          id: "source.switch", label: "Switch version…", icon: History, onSelect: () => openPanel(inst),
          ...offWhen(linked ? null : "A part of this document always follows it; relink it to another document's part to pin a version."),
        },
        {
          id: "source.update", label: st.latest ? `Update to latest (${st.latest.name})` : "Update to latest", icon: ArrowUpCircle,
          onSelect: () => st.latest && void switchInstance(inst, st.latest.id),
          ...offWhen(ro ?? (!linked ? "A part of this document is always up to date." : !st.latest ? "Its document has no versions yet." : st.kind === "version" && !st.updateAvailable ? "Already on the latest version." : null)),
        },
        {
          id: "source.workspace", label: "Follow the workspace (clear the pin)", onSelect: () => void switchInstance(inst, null),
          ...offWhen(ro ?? (!linked ? "A part of this document already follows it." : st.kind === "workspace" ? "Already following the workspace." : null)),
        },
        { id: "source.relink", label: "Relink to another part…", icon: Link2, onSelect: () => openPanel(inst, true), ...offWhen(ro) },
      ];
      return { kind: "submenu", id: "source", label: st.updateAvailable ? "Source · update available" : "Source", icon: FileBox, items };
    },
    updateAvailable: (inst) => sourceState(inst.source, versionsOf(inst.source)).updateAvailable,
    update(inst) {
      const st = sourceState(inst.source, versionsOf(inst.source));
      if (st.latest) {
        setTargetId(inst.id);
        void switchInstance(inst, st.latest.id);
      }
    },
  };
}

/** The other document's Components and their parts at a version (Relink), each rebuilt by that document. */
export async function partsAt(document: string, version: string | null, name: string): Promise<{ tab: string; tabName: string; part: string; name: string }[]> {
  const d = await linkedDocument(document, version);
  const studios = Object.values(d.tabs).filter((t) => t.kind.type === "part_studio").sort((a, b) => (a.order < b.order ? -1 : 1));
  const rows = await Promise.all(studios.map(async (t) => {
    const r = await loadLinked({ document, tab: t.id, part: "", version, document_name: name });
    return r.bodies.filter((b) => b.kind !== "surface").map((b) => ({ tab: t.id, tabName: t.name, part: b.id, name: b.name || t.name }));
  }));
  return rows.flat();
}
