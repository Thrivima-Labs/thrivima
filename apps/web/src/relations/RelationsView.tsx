/**
 * The Relationships view: the whole document as one graph, drawn the way
 * data flows (variables and Scaffolds at the top, assemblies and drawings
 * below), with what each link reads (live, a branch, a pinned version) and
 * whether it is in trouble. Everything is live: edit a variable and watch
 * what it reaches rebuild, repin a link to another version, mark a Scaffold
 * and see the top-down rules check the links.
 *
 * Canvas: drag the background to pan, the wheel to zoom (Ctrl/pinch on a
 * trackpad), drag a node to move it (for this visit only), click to select,
 * Shift+click a second node for the paths between them. Keys: arrows walk
 * the links, Enter opens the element, + − 0 zoom and fit, F focuses, Esc.
 * The List shows the same links as a table, for keyboards and screen readers.
 */
import { phrase } from "../i18n";
import { ArrowDownToLine, ArrowRight, ArrowRightToLine, ChevronDown, ChevronRight, Download, Focus, Maximize, Minus, Network, Plus, Search, SlidersHorizontal, Sparkles, Table2, Waves, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent } from "react";
import { buildRelations, downstream, pathsBetween, relationIssues, rulesActive, upstream, variableTrace, type RelEdge, type RelEdgeKind, type RelGraph, type RelIssue, type RelNode, type RelNodeKind } from "@graphicad/ai-core";
import type { DocSession } from "../doc/session";
import { orderedTabs, type Document } from "../doc/types";
import { local } from "../kernel/local";
import { studioScope } from "../docvars/scope";
import { elementReport, useElementReports } from "../shell/elementState";
import { Button, Checkbox, IconButton, Input, Popover, Segmented, Tooltip, usePersistentState, usePhone } from "../ui";
import { edgePath, layoutGraph, midpoint } from "./layout";
import { useRelationsData } from "./data";
import { setVariable } from "./actions";
import { Inspector, type Selection } from "./Inspector";
import { EDGE_WORDS, kindIconOf, versionLabel } from "./words";
import { VarRow } from "./VarRow";
import "./relations.css";

export interface RelationsViewProps {
  session: DocSession;
  /** Server mode: the document's server id. */
  server?: { docId: string; branch: string };
  readOnlyReason?: string;
  activeTab: string | null;
  request: { focus?: string; variable?: { name: string; tab?: string }; n: number };
  onClose: () => void;
  openTab: (id: string) => void;
}

type Group = "variables" | "derived" | "instances" | "context" | "outputs" | "documents";
const GROUP_OF: Record<RelEdgeKind, Group> = { variable: "variables", derived: "derived", instance: "instances", subassembly: "instances", context: "context", drawing: "outputs", bom: "outputs", cam: "outputs", sim: "outputs", canvas: "outputs", uses_this: "documents" };
const GROUP_WORDS: Record<Group, string> = { variables: "Variables", derived: "Derived", instances: "Instances and subassemblies", context: "In context", outputs: "Drawings, BOM, Manufacture, Simulation", documents: "Other documents" };
const NODE_W = 216;
const NODE_H = 68;
const BIG = 60;
const TAB_KINDS = new Set<RelNodeKind>(["part_studio", "assembly", "drawing", "bom", "cam", "sim", "canvas", "scad"]);
const isGroupEdge = (e: RelEdge) => e.id.startsWith("in:") || e.id.startsWith("partof:");

const useDoc = (session: DocSession): Document => useSyncExternalStore((l) => session.subscribe(l), () => session.doc(), () => session.doc());

/** Values of every variable a node shows: the document's, and each Component's in its own scope. */
function useValues(doc: Document) {
  return useMemo(() => {
    const out: Record<string, Record<string, { value?: number; dim?: string; error?: string }>> = {};
    try {
      const docVars = doc.variables ?? {};
      out[""] = local.expr("0", docVars).variables ?? {};
      for (const t of orderedTabs(doc)) {
        if (t.kind.type !== "part_studio" || !Object.keys(t.kind.variables).length) continue;
        out[t.id] = local.expr("0", studioScope(docVars, t.kind.variables, local.expr)).variables ?? {};
      }
    } catch {
      // The expression kernel is not loaded (it always is on a document page): values stay blank.
    }
    return out;
  }, [doc]);
}

export default function RelationsView(p: RelationsViewProps) {
  const { session } = p;
  const doc = useDoc(session);
  useElementReports();
  const readOnly = p.readOnlyReason != null || session.role() === "viewer" || session.role() === "commenter";
  const reason = p.readOnlyReason ?? (readOnly ? "You can view this document but not change it." : undefined);
  const [refresh, setRefresh] = useState(0);
  const data = useRelationsData(doc, p.server, refresh);
  const graph = useMemo(() => buildRelations(doc, data.opts), [doc, data.opts]);
  const issues = useMemo(() => relationIssues(doc, graph), [doc, graph]);
  const values = useValues(doc);

  const [chosen, setView] = usePersistentState<"graph" | "list">("graphicad.relations.view", "graph");
  // On a phone the List is the view: a graph of tens of nodes is not readable at that width, and the table is.
  const phone = usePhone();
  const view = phone ? "list" : chosen;
  const [direction, setDirection] = usePersistentState<"down" | "right">("graphicad.relations.direction", "down");
  const [hidden, setHidden] = usePersistentState<Group[]>("graphicad.relations.hidden", []);
  const [flow, setFlow] = usePersistentState<boolean>("graphicad.relations.flow", true);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState<Selection | null>(null);
  const [pathTo, setPathTo] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [pulse, setPulse] = useState<{ ids: Set<string>; n: number } | null>(null);
  const [varsOpen, setVarsOpen] = usePersistentState<boolean>("graphicad.relations.vars", true);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggleExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const canExpand = useCallback(
    (n: RelNode): boolean => {
      if (n.kind === "external") {
        if (graph.edges.some((e) => e.from === n.id && e.holders.some((h) => !!h.sourceTab))) return true;
        return !!(n.document && Object.values(data.linked[n.document]?.tabsAt ?? {}).some((m) => Object.keys(m).length > 0));
      }
      if (n.kind === "part_studio") return (n.partRefs?.length ?? 0) > 0;
      return false;
    },
    [graph.edges, data.linked],
  );

  // The request that opened the view: a node to centre, a variable to trace; a big document opens on the open element's lineage.
  useEffect(() => {
    const r = p.request;
    if (r.variable) setSel({ type: "var", name: r.variable.name, tab: r.variable.tab });
    // A phone shows details as a sheet over the list: only when something is picked.
    else if (r.focus && !phone && graph.nodes.some((n) => n.id === r.focus)) setSel({ type: "node", id: r.focus });
    if (graph.nodes.length > BIG && (r.focus ?? p.activeTab)) setFocus(r.focus ?? p.activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.request.n]);

  // ---- what is shown
  const issuesByEdge = useMemo(() => {
    const m = new Map<string, RelIssue[]>();
    for (const i of issues) if (i.edge) (m.get(i.edge) ?? m.set(i.edge, []).get(i.edge)!).push(i);
    return m;
  }, [issues]);
  const { shown, edgeSourceId } = useMemo((): { shown: RelGraph; edgeSourceId: Map<string, string> } => {
    let edges = graph.edges.filter((e) => !hidden.includes(GROUP_OF[e.kind]));
    let nodes = graph.nodes.filter((n) => !(hidden.includes("documents") && (n.kind === "external" || n.kind === "consumer")) && !(hidden.includes("variables") && n.kind === "variables"));
    const keep = new Set(nodes.map((n) => n.id));
    edges = edges.filter((e) => keep.has(e.from) && keep.has(e.to));
    if (problemsOnly) {
      edges = edges.filter((e) => e.status !== "ok" || (issuesByEdge.get(e.id) ?? []).some((i) => !i.waived && i.level !== "info"));
      const ends = new Set(edges.flatMap((e) => [e.from, e.to]));
      nodes = nodes.filter((n) => ends.has(n.id));
    }
    if (focus && keep.has(focus)) {
      const line = new Set([focus, ...upstream({ edges }, [focus]), ...downstream({ edges }, [focus])]);
      nodes = nodes.filter((n) => line.has(n.id));
      edges = edges.filter((e) => line.has(e.from) && line.has(e.to));
    }

    const edgeSourceId = new Map<string, string>();
    if (expanded.size === 0) return { shown: { document: graph.document, nodes, edges }, edgeSourceId };

    const extraNodes: RelNode[] = [];
    const seenExtra = new Set<string>();
    const pushExtra = (node: RelNode) => {
      if (seenExtra.has(node.id)) return;
      seenExtra.add(node.id);
      extraNodes.push(node);
    };
    const nextEdges: RelEdge[] = [];
    const groupEdges: RelEdge[] = [];

    const resolveExtTab = (docId: string, srcTab: string, preferredVersion: string): { name: string; kind: RelNodeKind } => {
      const tabsAt = data.linked[docId]?.tabsAt ?? {};
      const meta =
        tabsAt[preferredVersion]?.[srcTab] ??
        tabsAt[""]?.[srcTab] ??
        Object.values(tabsAt).map((m) => m[srcTab]).find(Boolean);
      const kind = meta && TAB_KINDS.has(meta.kind as RelNodeKind) ? (meta.kind as RelNodeKind) : "external";
      return { name: meta?.name || srcTab, kind };
    };

    const expandedExt = new Map<string, RelNode>();
    const expandedStudio = new Map<string, RelNode>();
    for (const n of nodes) {
      if (!expanded.has(n.id)) continue;
      if (n.kind === "external" && n.document) {
        expandedExt.set(n.id, n);
        const docId = n.document;
        const referenced = new Map<string, string>();
        for (const e of edges) {
          if (e.from !== n.id) continue;
          const ver = e.version.mode === "pinned" ? (e.version.version ?? "") : "";
          for (const h of e.holders) if (h.sourceTab && !referenced.has(h.sourceTab)) referenced.set(h.sourceTab, ver);
        }
        if (referenced.size === 0) {
          for (const [ver, tabs] of Object.entries(data.linked[docId]?.tabsAt ?? {})) {
            for (const tid of Object.keys(tabs)) if (!referenced.has(tid)) referenced.set(tid, ver);
          }
        }
        for (const [srcTab, ver] of referenced) {
          const childId = `ext:${docId}:${srcTab}`;
          const meta = resolveExtTab(docId, srcTab, ver);
          pushExtra({ id: childId, kind: meta.kind, name: meta.name, detail: `in ${n.name}`, document: docId });
          groupEdges.push({ id: `in:${n.id}->${childId}`, from: n.id, to: childId, kind: "instance", version: { mode: "live" }, status: "ok", holders: [] });
        }
      } else if (n.kind === "part_studio" && n.partRefs?.length) {
        expandedStudio.set(n.id, n);
        for (const pRef of n.partRefs) {
          const childId = `part:${n.id}:${pRef.id}`;
          pushExtra({ id: childId, kind: "part", name: pRef.name, detail: `in ${n.name}`, tab: n.id });
          groupEdges.push({ id: `partof:${n.id}->${childId}`, from: n.id, to: childId, kind: "instance", version: { mode: "live" }, status: "ok", holders: [] });
        }
      }
    }

    for (const e of edges) {
      const ext = expandedExt.get(e.from);
      if (ext && ext.document) {
        const groups = new Map<string, RelEdge["holders"]>();
        for (const h of e.holders) {
          if (!h.sourceTab) continue;
          (groups.get(h.sourceTab) ?? groups.set(h.sourceTab, []).get(h.sourceTab)!).push(h);
        }
        if (groups.size === 0) {
          nextEdges.push(e);
        } else if (groups.size === 1) {
          const [[srcTab, hs]] = [...groups];
          nextEdges.push({ ...e, from: `ext:${ext.document}:${srcTab}`, holders: hs });
        } else {
          for (const [srcTab, hs] of groups) {
            const visId = `${e.id}#${srcTab}`;
            edgeSourceId.set(visId, e.id);
            nextEdges.push({ ...e, id: visId, from: `ext:${ext.document}:${srcTab}`, holders: hs });
          }
        }
        continue;
      }
      const studio = expandedStudio.get(e.from);
      if (studio && e.kind === "instance") {
        const groups = new Map<string, RelEdge["holders"]>();
        for (const h of e.holders) {
          if (!h.sourcePart) continue;
          (groups.get(h.sourcePart) ?? groups.set(h.sourcePart, []).get(h.sourcePart)!).push(h);
        }
        const ensurePartChild = (partId: string, fallbackName: string) => {
          const childId = `part:${studio.id}:${partId}`;
          if (!seenExtra.has(childId)) {
            pushExtra({ id: childId, kind: "part", name: fallbackName || partId, detail: `in ${studio.name}`, tab: studio.id });
            groupEdges.push({ id: `partof:${studio.id}->${childId}`, from: studio.id, to: childId, kind: "instance", version: { mode: "live" }, status: "ok", holders: [] });
          }
          return childId;
        };
        if (groups.size === 0) {
          nextEdges.push(e);
        } else if (groups.size === 1) {
          const [[partId, hs]] = [...groups];
          nextEdges.push({ ...e, from: ensurePartChild(partId, hs[0]?.name ?? partId), holders: hs });
        } else {
          for (const [partId, hs] of groups) {
            const visId = `${e.id}#${partId}`;
            edgeSourceId.set(visId, e.id);
            nextEdges.push({ ...e, id: visId, from: ensurePartChild(partId, hs[0]?.name ?? partId), holders: hs });
          }
        }
        continue;
      }
      nextEdges.push(e);
    }

    return { shown: { document: graph.document, nodes: [...nodes, ...extraNodes], edges: [...groupEdges, ...nextEdges] }, edgeSourceId };
  }, [graph, hidden, problemsOnly, focus, issuesByEdge, expanded, data.linked]);
  const realEdgeId = useCallback((id: string) => edgeSourceId.get(id) ?? id, [edgeSourceId]);

  // ---- layout (recomputed when what is shown changes; dragged nodes keep their place for the visit)
  const layoutKey = JSON.stringify([shown.nodes.map((n) => n.id), shown.edges.map((e) => `${e.id}:${e.from}`), direction]);
  const layout = useMemo(
    () =>
      layoutGraph(
        shown.nodes.map((n) => ({ id: n.id, w: NODE_W, h: NODE_H, ...(n.kind === "variables" ? { rank: "first" as const } : n.kind === "consumer" ? { rank: "last" as const } : {}) })),
        shown.edges.map((e) => ({ id: e.id, from: e.from, to: e.to, back: e.kind === "context" })),
        { direction, rankGap: direction === "down" ? 76 : 120, nodeGap: 28 },
      ),
    [layoutKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [moved, setMoved] = useState<Map<string, { x: number; y: number }>>(new Map());
  useEffect(() => setMoved(new Map()), [layoutKey]);
  const posOf = useCallback((id: string) => moved.get(id) ?? layout.pos.get(id), [moved, layout]);
  const pointsOf = useCallback(
    (e: RelEdge) => {
      if (!moved.has(e.from) && !moved.has(e.to)) return layout.points.get(e.id) ?? [];
      const a = posOf(e.from);
      const b = posOf(e.to);
      if (!a || !b) return [];
      const down = direction === "down";
      const s = down ? Math.sign(b.y - a.y) || 1 : Math.sign(b.x - a.x) || 1;
      return down ? [{ x: a.x, y: a.y + (s * NODE_H) / 2 }, { x: b.x, y: b.y - (s * NODE_H) / 2 }] : [{ x: a.x + (s * NODE_W) / 2, y: a.y }, { x: b.x - (s * NODE_W) / 2, y: b.y }];
    },
    [moved, layout, posOf, direction],
  );

  // ---- highlight: a node's lineage, a link's ends, a variable's reach, the paths between two nodes
  const trace = useMemo(() => (sel?.type === "var" ? variableTrace(doc, graph, sel.name, sel.tab) : null), [sel, doc, graph]);
  const hl = useMemo(() => {
    const nodes = new Map<string, "self" | "up" | "down" | "reach" | "direct" | "path">();
    const edges = new Map<string, "up" | "down" | "flow" | "path" | "self">();
    if (sel?.type === "node" && pathTo) {
      for (const path of pathsBetween(shown, sel.id, pathTo).concat(pathsBetween(shown, pathTo, sel.id)))
        for (const id of path) {
          edges.set(id, "path");
          const e = shown.edges.find((x) => x.id === id);
          if (e) nodes.set(e.from, "path"), nodes.set(e.to, "path");
        }
      nodes.set(sel.id, "self");
      nodes.set(pathTo, "self");
    } else if (sel?.type === "node") {
      const up = upstream(shown, [sel.id]);
      const dn = downstream(shown, [sel.id]);
      for (const id of up) nodes.set(id, "up");
      for (const id of dn) nodes.set(id, "down");
      nodes.set(sel.id, "self");
      for (const e of shown.edges) {
        if ((e.to === sel.id || up.has(e.to)) && up.has(e.from)) edges.set(e.id, "up");
        else if ((e.from === sel.id || dn.has(e.from)) && dn.has(e.to)) edges.set(e.id, "down");
      }
    } else if (sel?.type === "edge") {
      const matched = shown.edges.filter((x) => x.id === sel.id || edgeSourceId.get(x.id) === sel.id);
      if (matched.length) {
        for (const e of matched) nodes.set(e.from, "self"), nodes.set(e.to, "self"), edges.set(e.id, "self");
      } else {
        const e = graph.edges.find((x) => x.id === sel.id);
        if (e) nodes.set(e.from, "self"), nodes.set(e.to, "self"), edges.set(e.id, "self");
      }
    } else if (trace) {
      const reach = new Set(trace.reach);
      if (!trace.tab && trace.direct.length) nodes.set("vars", "direct");
      for (const id of reach) nodes.set(id, "reach");
      for (const id of trace.direct) nodes.set(id, "direct");
      for (const e of shown.edges) if (reach.has(e.to) && (reach.has(e.from) || (e.from === "vars" && !trace.tab && (e.names ?? []).length))) edges.set(e.id, "flow");
    }
    return { nodes, edges, on: nodes.size > 0 };
  }, [sel, pathTo, shown, graph, trace]);

  // ---- canvas: pan and zoom
  const box = useRef<HTMLDivElement>(null);
  const [tf, setTf] = useState({ x: 0, y: 0, k: 1 });
  const fit = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const pad = 48;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const k = Math.max(0.2, Math.min(1.25, (w - pad * 2) / Math.max(1, layout.width), (h - pad * 2) / Math.max(1, layout.height)));
    setTf({ k, x: (w - layout.width * k) / 2, y: Math.max(pad, (h - layout.height * k) / 2) });
  }, [layout]);
  useLayoutEffect(fit, [layoutKey, view]); // eslint-disable-line react-hooks/exhaustive-deps
  const centreOn = useCallback(
    (id: string) => {
      const q = posOf(id);
      const el = box.current;
      if (!q || !el) return;
      setTf((t) => {
        const sx = q.x * t.k + t.x;
        const sy = q.y * t.k + t.y;
        if (sx > 80 && sx < el.clientWidth - 80 && sy > 60 && sy < el.clientHeight - 60) return t;
        return { ...t, x: el.clientWidth / 2 - q.x * t.k, y: el.clientHeight / 2 - q.y * t.k };
      });
    },
    [posOf],
  );
  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const el = box.current;
    if (!el) return;
    const ax = cx ?? el.clientWidth / 2;
    const ay = cy ?? el.clientHeight / 2;
    setTf((t) => {
      const k = Math.max(0.15, Math.min(3, t.k * factor));
      return { k, x: ax - ((ax - t.x) * k) / t.k, y: ay - ((ay - t.y) * k) / t.k };
    });
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      // Shift (or a sideways trackpad swipe) pans; the wheel and a pinch zoom, as in the 3D views.
      if (e.shiftKey || (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY))) setTf((t) => ({ ...t, x: t.x - (e.shiftKey ? e.deltaY : e.deltaX), y: e.shiftKey ? t.y : t.y - e.deltaY }));
      else zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoomAt, view]);

  const drag = useRef<{ kind: "pan" | "node"; id?: string; x: number; y: number; ox: number; oy: number; moved: boolean; shift: boolean } | null>(null);
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    // Controls inside nodes or on the canvas (expand/collapse, zoom, edge pills) keep their clicks: capturing the pointer would take them.
    if ((e.target as HTMLElement).closest("button, input, [data-edge-pill]")) return;
    const nodeEl = (e.target as HTMLElement).closest<HTMLElement>("[data-node]");
    const id = nodeEl?.dataset.node;
    const start = id ? posOf(id) : null;
    drag.current = id && start && e.button === 0 ? { kind: "node", id, x: e.clientX, y: e.clientY, ox: start.x, oy: start.y, moved: false, shift: e.shiftKey } : { kind: "pan", x: e.clientX, y: e.clientY, ox: tf.x, oy: tf.y, moved: false, shift: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    if (d.kind === "pan") setTf((t) => ({ ...t, x: d.ox + dx, y: d.oy + dy }));
    else if (d.id) {
      const id = d.id;
      setMoved((m) => new Map(m).set(id, { x: d.ox + dx / tf.k, y: d.oy + dy / tf.k }));
    }
  };
  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    if (d.kind === "node" && d.id) pick(d.id, d.shift);
    else if (d.kind === "pan" && !(e.target as HTMLElement).closest("[data-edge-hit]")) {
      setSel(null);
      setPathTo(null);
    }
  };

  const pick = (id: string, shift = false) => {
    if (shift && sel?.type === "node" && sel.id !== id) setPathTo(id);
    else {
      setPathTo(null);
      setSel({ type: "node", id });
    }
  };
  const pickEdge = (id: string) => {
    setPathTo(null);
    setSel({ type: "edge", id });
  };

  // ---- keys on the canvas
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    const cur = sel?.type === "node" ? sel.id : null;
    const go = (id: string | undefined) => {
      if (!id) return;
      e.preventDefault();
      pick(id);
      centreOn(id);
    };
    const k = e.key;
    if (k === "+" || k === "=") return void zoomAt(1.2);
    if (k === "-" || k === "_") return void zoomAt(1 / 1.2);
    if (k === "0") return void fit();
    if (!cur) {
      if (k.startsWith("Arrow")) go(shown.nodes[0]?.id);
      return;
    }
    const p0 = posOf(cur)!;
    const down = direction === "down";
    const along = (fwd: boolean) => shown.edges.filter((x) => (fwd ? x.from === cur : x.to === cur)).map((x) => (fwd ? x.to : x.from));
    const across = (dirn: 1 | -1) =>
      shown.nodes
        .filter((n) => n.id !== cur && Math.abs((down ? posOf(n.id)!.y : posOf(n.id)!.x) - (down ? p0.y : p0.x)) < 2)
        .map((n) => ({ id: n.id, d: ((down ? posOf(n.id)!.x : posOf(n.id)!.y) - (down ? p0.x : p0.y)) * dirn }))
        .filter((n) => n.d > 0)
        .sort((a, b) => a.d - b.d)[0]?.id;
    if (k === (down ? "ArrowDown" : "ArrowRight")) go(along(true)[0]);
    else if (k === (down ? "ArrowUp" : "ArrowLeft")) go(along(false)[0]);
    else if (k === (down ? "ArrowRight" : "ArrowDown")) go(across(1));
    else if (k === (down ? "ArrowLeft" : "ArrowUp")) go(across(-1));
    else if (k === "Enter") {
      const n = graph.nodes.find((x) => x.id === cur);
      if (n?.tab) {
        e.preventDefault();
        p.openTab(n.tab);
        p.onClose();
      }
    } else if (k === "f" || k === "F") setFocus((f) => (f === cur ? null : cur));
  };

  // Esc: a path, then the selection, then a focus, then the view.
  useEffect(() => {
    // Capture phase: the view is modal, so the element underneath (a viewport's selection, a dock) must not see this Esc too.
    // Text fields keep theirs (put the text back), and so do open dropdowns and popovers (portalled outside the view).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      const inView = !t || t === document.body || !!t.closest?.(".rel-view");
      if (!inView || t?.closest?.("input, textarea, [contenteditable], [role=listbox], [role=menu]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (pathTo) setPathTo(null);
      else if (sel) setSel(null);
      else if (focus) setFocus(null);
      else p.onClose();
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [pathTo, sel, focus, p]);

  // After a variable change: the nodes it reaches pulse, and their links run, once.
  const changed = (name: string, tab?: string) => {
    const t = variableTrace(session.doc(), buildRelations(session.doc(), data.opts), name, tab);
    setPulse({ ids: new Set([...(tab ? [] : ["vars"]), ...t.reach]), n: Date.now() });
    setSel({ type: "var", name, tab });
  };
  useEffect(() => {
    if (!pulse) return;
    const t = setTimeout(() => setPulse(null), 1600);
    return () => clearTimeout(t);
  }, [pulse]);

  const match = useCallback((n: RelNode) => !query.trim() || n.name.toLowerCase().includes(query.trim().toLowerCase()), [query]);
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const counts = { errors: issues.filter((i) => !i.waived && i.level === "error").length, warnings: issues.filter((i) => !i.waived && i.level === "warning").length };
  const docId = doc.id;

  const exportCsv = () => {
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = [["From", "To", "Link", "Version", "Status", "Where"].map(q).join(",")];
    for (const e of graph.edges) rows.push([nodeById.get(e.from)?.name ?? e.from, nodeById.get(e.to)?.name ?? e.to, EDGE_WORDS[e.kind], versionLabel(e), e.status === "ok" ? "OK" : (e.note ?? e.status), e.holders.map((h) => h.name).join("; ")].map(q).join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
    a.download = `${doc.name || "document"} relationships.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="rel-view" role="dialog" aria-modal="true" aria-label={phrase("Relationships")}>
      <div className="rel-bar">
        <span className="rel-title">
          <Network size={18} aria-hidden="true" />
          <span>{phrase("Relationships")}</span>
          <span className="rel-sub">
            {graph.nodes.length} {graph.nodes.length === 1 ? phrase("element") : phrase("elements")} · {graph.edges.length} {graph.edges.length === 1 ? phrase("link") : phrase("links")}
            {counts.errors + counts.warnings > 0 && (
              <button type="button" className={`rel-count${counts.errors ? " is-error" : " is-warning"}`} onClick={() => setSel(null)}>
                {counts.errors ? `${counts.errors} broken` : ""}
                {counts.errors && counts.warnings ? " · " : ""}
                {counts.warnings ? `${counts.warnings} to check` : ""}
              </button>
            )}
            {data.loading && <span className="rel-loading">{phrase("reading linked documents…")}</span>}
          </span>
        </span>
        {!phone && (
          <Segmented
            aria-label={phrase("Show as")}
            size={24}
            value={view}
            onValueChange={(v) => setView(v as "graph" | "list")}
            options={[
              { value: "graph", label: "Graph", icon: Network },
              { value: "list", label: "List", icon: Table2 },
            ]}
          />
        )}
        <div className="rel-search">
          <Search size={14} aria-hidden="true" />
          <Input
            size={24}
            aria-label={phrase("Find an element")}
            placeholder={phrase("Find an element")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const n = shown.nodes.find(match);
                if (n) pick(n.id), centreOn(n.id);
              }
            }}
          />
        </div>
        <Popover
          label="Filters"
          side="bottom"
          align="end"
          trigger={<Button size="sm" variant={hidden.length || problemsOnly ? "secondary" : "ghost"}><SlidersHorizontal size={14} aria-hidden="true" /> {phrase("Filters")}{hidden.length || problemsOnly ? ` (${hidden.length + (problemsOnly ? 1 : 0)})` : ""}</Button>}
        >
          <div className="rel-filters">
            <p className="rel-filters-head">{phrase("Show links")}</p>
            {(Object.keys(GROUP_WORDS) as Group[]).map((g) => (
              <Checkbox key={g} label={GROUP_WORDS[g]} checked={!hidden.includes(g)} onCheckedChange={(on) => setHidden(on ? hidden.filter((x) => x !== g) : [...hidden, g])} />
            ))}
            <hr />
            <Checkbox label={phrase("Only links with problems")} checked={problemsOnly} onCheckedChange={setProblemsOnly} />
            <Checkbox label={phrase("Animate data flow")} checked={flow} onCheckedChange={setFlow} />
          </div>
        </Popover>
        {view === "graph" && (
          <IconButton label={direction === "down" ? "Lay out left to right" : "Lay out top to bottom"} icon={direction === "down" ? ArrowRightToLine : ArrowDownToLine} onClick={() => setDirection(direction === "down" ? "right" : "down")} />
        )}
        <IconButton label="Download the links as CSV" icon={Download} onClick={exportCsv} />
        <IconButton label="Close Relationships (Esc)" icon={X} onClick={p.onClose} />
      </div>

      <div className="rel-body">
        {varsOpen && (
          <VariablesList
            doc={doc}
            values={values}
            readOnly={readOnly}
            reason={reason}
            selected={sel?.type === "var" ? sel : null}
            onSelect={(name, tab) => setSel({ type: "var", name, tab })}
            onSet={(name, expr, tab) => {
              if (setVariable(session, name, expr, tab)) changed(name, tab);
            }}
            onClose={() => setVarsOpen(false)}
          />
        )}

        <div className="rel-main">
          {view === "graph" ? (
            <div
              ref={box}
              className={`rel-canvas${hl.on ? " has-hl" : ""}${flow ? " is-flow" : ""}`}
              tabIndex={0}
              role="group"
              aria-label={phrase("Relationship graph. Arrow keys walk the links, Enter opens an element, plus and minus zoom.")}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => (drag.current = null)}
              onKeyDown={onKeyDown}
            >
              <div className="rel-world" style={{ transform: `translate(${tf.x}px, ${tf.y}px) scale(${tf.k})` }}>
                <svg className="rel-edges" width={Math.max(1, layout.width)} height={Math.max(1, layout.height)} overflow="visible" aria-hidden="true">
                  <defs>
                    {["base", "up", "down", "flow", "warn", "bad", "path"].map((m) => (
                      <marker key={m} id={`rel-m-${m}`} className={`rel-mark is-${m}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                        <path d="M0 0L10 5L0 10z" />
                      </marker>
                    ))}
                  </defs>
                  {shown.edges.map((e) => {
                    const pts = pointsOf(e);
                    if (pts.length < 2) return null;
                    const h = hl.edges.get(e.id);
                    const group = isGroupEdge(e);
                    const rid = realEdgeId(e.id);
                    const rule = !group && (issuesByEdge.get(rid) ?? []).some((i) => !i.waived && i.level === "warning" && ["upward", "sideways", "skip"].includes(i.rule));
                    const tone = group ? "base" : e.status === "broken" ? "bad" : rule ? "bad" : e.status === "newer" || e.status === "stale" ? "warn" : "base";
                    const mark = h === "up" ? "up" : h === "down" ? "down" : h === "flow" ? "flow" : h === "path" || h === "self" ? "path" : tone;
                    const d = edgePath(pts, direction);
                    const pulsing = !group && pulse && pulse.ids.has(e.to) && (pulse.ids.has(e.from) || e.from === "vars");
                    return (
                      <g key={e.id} className={`rel-edge k-${e.kind} t-${tone}${group ? " is-group" : ""}${rule ? " is-rule" : ""}${h ? ` hl-${h}` : ""}${pulsing ? " is-pulse" : ""}`}>
                        <path d={d} className="rel-edge-line" markerEnd={group ? undefined : `url(#rel-m-${mark})`} />
                        {!group && <path d={d} className="rel-edge-hit" data-edge-hit="" onClick={() => pickEdge(rid)} />}
                      </g>
                    );
                  })}
                </svg>
                {shown.edges.map((e) => {
                  if (isGroupEdge(e)) return null;
                  const label = e.kind === "context" ? "in context" : e.version.mode === "live" ? "" : versionLabel(e, true);
                  if (!label) return null;
                  const rid = realEdgeId(e.id);
                  const m = midpoint(pointsOf(e));
                  const tone = e.status === "broken" ? "bad" : e.status === "newer" || e.status === "stale" ? "warn" : "base";
                  return (
                    <button key={`l-${e.id}`} type="button" data-edge-pill="" className={`rel-pill t-${tone}${sel?.type === "edge" && sel.id === rid ? " is-on" : ""}`} style={{ left: m.x, top: m.y }} onClick={() => pickEdge(rid)} title={e.note ?? undefined}>
                      {label}
                      {e.status === "newer" && e.latest ? <span className="rel-pill-new"><ArrowRight size={10} aria-label="newer:" className="rel-arrow" />{e.latest.name}</span> : null}
                    </button>
                  );
                })}
                {shown.nodes.map((n) => {
                  const q = posOf(n.id);
                  if (!q) return null;
                  const h = hl.nodes.get(n.id);
                  const report = n.tab ? elementReport(`${docId}:${n.tab}`) : undefined;
                  const nodeIssues = issues.filter((i) => !i.waived && i.level !== "info" && (i.node === n.id || (i.edge && graph.edges.find((x) => x.id === i.edge)?.to === n.id)));
                  return (
                    <div
                      key={n.id}
                      data-node={n.id}
                      role="button"
                      tabIndex={-1}
                      aria-pressed={sel?.type === "node" && sel.id === n.id}
                      aria-label={`${n.name}, ${n.detail}`}
                      className={`rel-node k-${n.kind}${n.scaffold ? " is-scaffold" : ""}${h ? ` hl-${h}` : ""}${match(n) ? "" : " is-unmatched"}${pulse?.ids.has(n.id) ? " is-pulse" : ""}${n.tab === p.activeTab ? " is-current" : ""}`}
                      style={{ left: q.x - NODE_W / 2, top: q.y - NODE_H / 2, width: NODE_W, height: NODE_H }}
                      onDoubleClick={() => {
                        if (n.tab) {
                          p.openTab(n.tab);
                          p.onClose();
                        }
                      }}
                    >
                      <span className="rel-node-icon">{kindIconOf(n)}</span>
                      <span className="rel-node-text">
                        <span className="rel-node-name">{n.name}</span>
                        <span className="rel-node-detail">
                          {n.scaffold ? "Scaffold · " : ""}
                          {n.detail}
                        </span>
                        <span className="rel-node-chips">
                          {n.vars && Object.keys(n.vars.owns).length > 0 && <span className="rel-chip">{Object.keys(n.vars.owns).length} own</span>}
                          {n.vars && n.vars.reads.length > 0 && <span className="rel-chip">reads {n.vars.reads.length}</span>}
                          {n.scaffoldSuggested && <span className="rel-chip is-hint"><Sparkles size={10} aria-hidden="true" /> scaffold?</span>}
                          {report?.errors ? <span className="rel-chip is-bad">{report.errors} failing</span> : null}
                          {nodeIssues.length > 0 && <span className="rel-chip is-warn">{nodeIssues.length} to check</span>}
                        </span>
                      </span>
                      {canExpand(n) && (
                        <button
                          type="button"
                          className="rel-expand"
                          data-expand={n.id}
                          aria-expanded={expanded.has(n.id)}
                          aria-label={expanded.has(n.id) ? `Collapse ${n.name}` : `Expand ${n.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(n.id);
                          }}
                        >
                          {expanded.has(n.id) ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {shown.nodes.length === 0 && <p className="rel-empty">{problemsOnly ? phrase("No link has a problem.") : phrase("Nothing to show with these filters.")}</p>}
              <div className="rel-zoom">
                {!varsOpen && <Button size="sm" variant="secondary" onClick={() => setVarsOpen(true)}>{phrase("Variables")}</Button>}
                {focus && (
                  <Button size="sm" variant="secondary" onClick={() => setFocus(null)}>
                    <Focus size={14} aria-hidden="true" /> {phrase("Show everything")}
                  </Button>
                )}
                <Tooltip content={phrase("Animate data flow")}>
                  <IconButton label="Animate data flow" icon={Waves} size={28} aria-pressed={flow} onClick={() => setFlow(!flow)} />
                </Tooltip>
                <IconButton label="Zoom out (−)" icon={Minus} size={28} onClick={() => zoomAt(1 / 1.2)} />
                <span className="rel-zoom-k">{Math.round(tf.k * 100)}%</span>
                <IconButton label="Zoom in (+)" icon={Plus} size={28} onClick={() => zoomAt(1.2)} />
                <IconButton label="Fit everything (0)" icon={Maximize} size={28} onClick={fit} />
              </div>
              <Legend rules={rulesActive(graph)} />
            </div>
          ) : (
            <LinkList graph={graph} issuesByEdge={issuesByEdge} selected={sel?.type === "edge" ? sel.id : null} onPick={pickEdge} match={(id) => { const n = nodeById.get(id); return !n || match(n); }} hidden={hidden} />
          )}
        </div>

        {(!phone || sel) && <Inspector
          session={session}
          doc={doc}
          graph={graph}
          shown={shown}
          expanded={expanded}
          onToggleExpand={toggleExpand}
          canExpand={canExpand}
          realEdgeId={realEdgeId}
          issues={issues}
          values={values}
          linked={data.linked}
          server={!!p.server}
          usedByKnown={data.usedByKnown}
          readOnly={readOnly}
          reason={reason}
          selection={sel}
          pathTo={pathTo}
          trace={trace}
          focus={focus}
          onSelect={(s) => {
            setPathTo(null);
            setSel(s);
            if (s?.type === "node") centreOn(s.id);
          }}
          onFocus={(id) => setFocus(id)}
          onOpenTab={(id) => {
            p.openTab(id);
            p.onClose();
          }}
          onVariableChanged={changed}
          onRefresh={() => setRefresh((n) => n + 1)}
        {...(phone ? { onClose: () => setSel(null) } : {})}
        />}
      </div>
    </div>
  );
}

function Legend({ rules }: { rules: boolean }) {
  return (
    <div className="rel-legend" aria-hidden="true">
      <span><i className="rel-sw is-live" /> live</span>
      <span><i className="rel-sw is-pin" /> pinned version</span>
      <span><i className="rel-sw is-warn" /> newer version or stale</span>
      <span><i className="rel-sw is-bad" /> broken{rules ? " or breaks a rule" : ""}</span>
      <span><i className="rel-sw is-scaffold" /> Scaffold</span>
    </div>
  );
}

// ---------------------------------------------------------------- variables, beside the graph

interface VariablesListProps {
  doc: Document;
  values: Record<string, Record<string, { value?: number; dim?: string; error?: string }>>;
  readOnly: boolean;
  reason?: string;
  selected: { name: string; tab?: string } | null;
  onSelect: (name: string, tab?: string) => void;
  onSet: (name: string, expr: string, tab?: string) => void;
  onClose: () => void;
}

function VariablesList(p: VariablesListProps) {
  const docVars = p.doc.variables ?? {};
  const groups = [
    { tab: undefined as string | undefined, name: "Document variables", vars: docVars },
    ...orderedTabs(p.doc)
      .filter((t) => t.kind.type === "part_studio" && Object.keys(t.kind.variables).length > 0)
      .map((t) => ({ tab: t.id as string | undefined, name: t.name, vars: (t.kind as { variables: Record<string, string> }).variables })),
  ];
  const total = groups.reduce((s, g) => s + Object.keys(g.vars).length, 0);
  return (
    <aside className="rel-vars" aria-label={phrase("Variables")}>
      <div className="rel-side-head">
        <span>{phrase("Variables")}</span>
        <IconButton label="Hide variables" icon={X} size={24} onClick={p.onClose} />
      </div>
      <p className="rel-hint">{phrase("Pick one to see everything it rebuilds. Edit it here and watch the change flow.")}</p>
      {total === 0 && <p className="rel-hint">{phrase("No variables yet. Add document variables from the Document variables panel, or in a Component.")}</p>}
      {groups.map((g) =>
        Object.keys(g.vars).length === 0 ? null : (
          <section key={g.tab ?? "doc"} className="rel-vars-group">
            <h3>{g.name}</h3>
            {Object.keys(g.vars)
              .sort((a, b) => a.localeCompare(b))
              .map((name) => (
                <VarRow
                  key={name}
                  name={name}
                  tab={g.tab}
                  expr={g.vars[name]}
                  value={p.values[g.tab ?? ""]?.[name]}
                  scope={g.tab ? { ...docVars, ...g.vars } : docVars}
                  lengthUnit={p.doc.units || "mm"}
                  readOnly={p.readOnly}
                  selected={p.selected?.name === name && p.selected.tab === g.tab}
                  onSelect={() => p.onSelect(name, g.tab)}
                  onSet={(e) => p.onSet(name, e, g.tab)}
                />
              ))}
          </section>
        ),
      )}
      {p.readOnly && p.reason && <p className="rel-hint">{p.reason}</p>}
    </aside>
  );
}

// ---------------------------------------------------------------- the list

function LinkList({ graph, issuesByEdge, selected, onPick, match, hidden }: { graph: RelGraph; issuesByEdge: Map<string, RelIssue[]>; selected: string | null; onPick: (id: string) => void; match: (id: string) => boolean; hidden: Group[] }) {
  const name = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const rows = graph.edges.filter((e) => !hidden.includes(GROUP_OF[e.kind]) && (match(e.from) || match(e.to)));
  return (
    <div className="rel-list">
      <table>
        <caption className="ui-sr-only">{phrase("Every link in this document")}</caption>
        <thead>
          <tr>
            <th scope="col">{phrase("From")}</th>
            <th scope="col">{phrase("To")}</th>
            <th scope="col">{phrase("Link")}</th>
            <th scope="col">{phrase("Version")}</th>
            <th scope="col">{phrase("Status")}</th>
            <th scope="col">{phrase("Where")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => {
            const open = (issuesByEdge.get(e.id) ?? []).filter((i) => !i.waived && i.level !== "info");
            return (
              <tr key={e.id} className={selected === e.id ? "is-on" : undefined}>
                <td>
                  <button type="button" className="rel-link" onClick={() => onPick(e.id)}>
                    {name.get(e.from) ?? e.from}
                  </button>
                </td>
                <td>{name.get(e.to) ?? e.to}</td>
                <td>{EDGE_WORDS[e.kind]}</td>
                <td>{versionLabel(e)}</td>
                <td className={e.status !== "ok" || open.length ? "is-warn" : undefined}>{e.status === "broken" ? "Broken" : e.status === "newer" ? `Newer: ${e.latest?.name ?? ""}` : e.status === "stale" ? "Stale" : open.length ? open.map((i) => i.rule).join(", ") : "OK"}</td>
                <td>{e.holders.length > 3 ? `${e.holders.length} places` : e.holders.map((h) => h.name).join(", ")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="rel-empty">{phrase("No links to show.")}</p>}
    </div>
  );
}


