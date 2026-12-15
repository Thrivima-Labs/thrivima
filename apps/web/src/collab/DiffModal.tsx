/**
 * The 3D diff (plan 4.10 task 11, CO-12): two states of a Component in one
 * modal, with the change list on the left.
 *
 * - **Overlay**: the newer model as a ghost, material added and removed in
 *   the diff colours (S1's `diff-*` roles, so each theme draws its tokens).
 * - **Side by side**: before on the left with its removed material, after on
 *   the right with its added material; the two cameras move together.
 * - **Before** and **After**: each state as a normal model.
 *
 * Pointing at a change (or focusing it with the arrow keys) lights up the
 * faces its feature made, or the added or removed material. The legend leaves
 * out entries with nothing in them. It is a Dialog: focus stays inside and
 * Esc closes it, before it can reach the dock behind.
 */
import { phrase } from "../i18n";
import { Box, Columns2, History, Layers, SquareMinus, SquarePlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import { type CameraState, type Document, orderedTabs, type Tab } from "../doc/types";
import { facesOfFeature } from "../partstudio/references";
import type { RegenBody } from "../partstudio/regen";
import { Button, Dialog, EmptyState, friendlyError, plural, Segmented, Select, Spinner } from "../ui";
import type { NavPreset } from "../viewport/navigation";
import type { Highlight, ViewBody, ViewportHandle } from "../viewport/types";
import { Viewport } from "../viewport/Viewport";
import { cx } from "./cx";
import { type ChangeItem, changedStudios, changeItems, type DocDiff, defaultStudio } from "./diffChanges";
import { ChangeMark, ChangeText } from "./DiffView";
import { type DiffState, fmtVolume, meaningful, useDiffGeometry } from "./diff3d";
import { paramLabel } from "./labels";
import { rovingKeys } from "./rowMenu";

export type DiffMode = "overlay" | "side" | "before" | "after";

export interface DiffModalProps {
  docId: string;
  branch: string;
  /** DocRefs of the two states, older first. */
  from: string;
  to: string;
  /** How people know the two states: "V1", "main", "deeper". */
  fromLabel: string;
  toLabel: string;
  /** The newer document, for tab, feature and part names. */
  doc?: Document | null;
  /** The changes to list; fetched from `/diff` when absent. */
  changes?: DocDiff | null;
  theme: "dark" | "light";
  navPreset: NavPreset;
  onClose: () => void;
  initialMode?: DiffMode;
  initialTab?: string;
}

const MODES = [
  { value: "overlay", label: "Overlay", icon: Layers },
  { value: "side", label: "Side by side", icon: Columns2 },
  { value: "before", label: "Before", icon: History },
  { value: "after", label: "After", icon: Box },
] as const;

/** A row of the list that is not a document change: the added or removed material itself. */
type Hot = { kind: "change"; item: ChangeItem } | { kind: "material"; which: "added" | "removed" } | null;

type DiffRefMeta = { branch_id?: string; seq?: number; content_hash?: string };

function diffFingerprint(diff: DocDiff | null, doc: Document | null | undefined, tab: string): string {
  const from = diff?.from as DiffRefMeta | undefined;
  const to = diff?.to as DiffRefMeta | undefined;
  if (from && typeof from === "object" && to && typeof to === "object" && (from.seq != null || from.content_hash || to.seq != null || to.content_hash)) {
    return `${from.branch_id ?? ""}:${from.seq ?? ""}:${from.content_hash ?? ""}|${to.branch_id ?? ""}:${to.seq ?? ""}:${to.content_hash ?? ""}`;
  }
  if (!doc || !tab) return "";
  const t = doc.tabs[tab];
  return t ? JSON.stringify(t) : "";
}

export function DiffModal(p: DiffModalProps) {
  const changes = useChanges(p);
  const { tabs, tab, setTab, options, known } = useStudioPick(p, changes, p.initialTab);
  const [mode, setMode] = useState<DiffMode>(p.initialMode ?? "overlay");
  const [hot, setHot] = useState<Hot>(null);
  const fingerprint = useMemo(() => diffFingerprint(changes.diff, p.doc, tab), [changes.diff, p.doc, tab]);
  const geo = useDiffGeometry(tab ? { docId: p.docId, branch: p.branch, from: p.from, to: p.to, tab, fingerprint, doc: p.doc } : null);
  const items = useMemo(() => (changes.diff ? changeItems(changes.diff, p.doc, paramLabel).filter((c) => !c.tabId || c.tabId === tab) : []), [changes.diff, p.doc, tab]);
  const elsewhere = useMemo(() => (changes.diff ? changeItems(changes.diff, p.doc, paramLabel).filter((c) => c.tabId && c.tabId !== tab).length : 0), [changes.diff, p.doc, tab]);
  const title = `3D changes: ${p.fromLabel} → ${p.toLabel}`;

  return (
    <Dialog open onOpenChange={(o) => !o && p.onClose()} title={title} size={800} className="co-diff-dialog">
      <div className="co-diff-bar">
        <Segmented aria-label={phrase("Show")} size={28} value={mode} onValueChange={(v) => setMode(v as DiffMode)} options={MODES.map((m) => ({ ...m }))} />
        {tabs.length > 1 && <Select aria-label={phrase("Component")} size={28} value={tab || undefined} placeholder={phrase("Component")} onValueChange={setTab} options={options} />}
        <Legend geo={geo} mode={mode} />
      </div>
      <div className="co-diff-main">
        <aside className="co-diff-side" aria-label={phrase("Changes")}>
          <MaterialRows geo={geo} hot={hot} setHot={setHot} />
          <h3 className="co-diff-side-title">
            {phrase("Changes")}
            {items.length > 0 && <span className="co-block-count num">{items.length}</span>}
          </h3>
          {changes.error ? (
            <p className="co-error" role="alert">
              {changes.error}
            </p>
          ) : !changes.diff ? (
            <p className="co-hint co-diff-side-pad">{phrase("Listing the changes…")}</p>
          ) : items.length ? (
            <ul className="diff-list co-diff-changes" onKeyDown={rovingKeys("[data-change]")} onMouseLeave={() => setHot(null)}>
              {items.map((c, i) => (
                <li
                  key={c.key}
                  className={cx(`diff-${c.kind}`, "co-diff-change", hot?.kind === "change" && hot.item.key === c.key && "is-hot")}
                  data-change={c.key}
                  tabIndex={i === 0 ? 0 : -1}
                  onMouseEnter={() => setHot({ kind: "change", item: c })}
                  onFocus={() => setHot({ kind: "change", item: c })}
                  onBlur={() => setHot(null)}
                >
                  <ChangeMark kind={c.kind} />
                  <span className="diff-text">
                    <ChangeText c={c} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="co-hint co-diff-side-pad">{phrase("No changes to this Component's features.")}</p>
          )}
          {elsewhere > 0 && <p className="co-hint co-diff-side-pad">{plural(elsewhere, "more change is", "more changes are")} in other tabs.</p>}
        </aside>
        {known && !tabs.length ? (
          <div className="co-diff-views">
            <EmptyState size="sm" icon={Box} title={phrase("No Component to compare")} description="The 3D diff compares the geometry of Components. The Changes list shows everything else." />
          </div>
        ) : (
          <Views geo={geo} mode={mode} hot={hot} p={p} controls />
        )}
      </div>
    </Dialog>
  );
}

/**
 * Which Component the 3D diff shows (F33): the one asked for, else the
 * first whose geometry changed once the changes are known, else the first.
 * Until the changes arrive nothing is regenerated, so the diff never starts
 * on a Component that did not change. Changed Components say so in the picker.
 */
function useStudioPick(p: Pick<DiffModalProps, "doc">, changes: { diff: DocDiff | null; error: string | null }, initial?: string) {
  const removedIds = useMemo(
    () => new Set((changes.diff?.tabs.removed ?? []).filter((t) => t.type === "part_studio").map((t) => t.id)),
    [changes.diff],
  );
  const tabs = useMemo(() => {
    const present = p.doc ? orderedTabs(p.doc).filter((t) => t.kind.type === "part_studio") : [];
    const seen = new Set(present.map((t) => t.id));
    const removed: Tab[] = (changes.diff?.tabs.removed ?? [])
      .filter((t) => t.type === "part_studio" && !seen.has(t.id))
      .map((t) => ({ id: t.id, name: t.name, order: present.length, kind: { type: "part_studio", features: {}, feature_order: [], variables: {} } }) as unknown as Tab);
    return [...present, ...removed];
  }, [p.doc, changes.diff]);
  const [picked, setPicked] = useState<string | null>(initial ?? null);
  const known = !!changes.diff || !!changes.error;
  const validPicked = picked && tabs.some((t) => t.id === picked) ? picked : null;
  const tab = known ? (validPicked ?? defaultStudio(changes.diff, tabs)) : "";
  const changed = useMemo(() => new Set(changedStudios(changes.diff, tabs)), [changes.diff, tabs]);
  const options = tabs.map((t) => ({
    value: t.id,
    label: removedIds.has(t.id) ? `${t.name} (removed)` : changed.has(t.id) ? `${t.name} (changed)` : t.name,
  }));
  return { tabs, tab, setTab: setPicked as (id: string) => void, options, known };
}

/** The document changes to list: given, or fetched once. */
function useChanges(p: Pick<DiffModalProps, "changes" | "docId" | "from" | "to">): { diff: DocDiff | null; error: string | null } {
  const [fetched, setFetched] = useState<{ diff: DocDiff | null; error: string | null }>({ diff: null, error: null });
  const given = p.changes;
  useEffect(() => {
    if (given) return;
    let alive = true;
    setFetched({ diff: null, error: null });
    api<DocDiff>("GET", `/documents/${p.docId}/diff?from=${encodeURIComponent(p.from)}&to=${encodeURIComponent(p.to)}`).then(
      (d) => alive && setFetched({ diff: d, error: null }),
      (e) => alive && setFetched({ diff: null, error: friendlyError(e) }),
    );
    return () => {
      alive = false;
    };
  }, [given, p.docId, p.from, p.to]);
  return given ? { diff: given, error: null } : fetched;
}

// ---------------------------------------------------------------- legend and material rows

/** Swatches for what is on screen; entries with nothing in them are left out (CO-12). */
function Legend({ geo, mode }: { geo: DiffState; mode: DiffMode }) {
  if (geo.status !== "ready") return <span className="legend" aria-live="polite" />;
  const added = geo.diff.added && meaningful(geo.diff.addedVolume);
  const removed = geo.diff.removed && meaningful(geo.diff.removedVolume);
  const showsDiff = mode === "overlay" || mode === "side";
  return (
    <span className="legend" aria-live="polite">
      {showsDiff && added && (
        <span className="legend-item">
          <span className="sw add" aria-hidden="true" /> {phrase("added")} {fmtVolume(geo.diff.addedVolume)}
        </span>
      )}
      {showsDiff && removed && (
        <span className="legend-item">
          <span className="sw del" aria-hidden="true" /> {phrase("removed")} {fmtVolume(geo.diff.removedVolume)}
        </span>
      )}
      {showsDiff && (added || removed) && (
        <span className="legend-item">
          <span className="sw same" aria-hidden="true" /> {phrase("unchanged")}
        </span>
      )}
      {!added && !removed && <span className="legend-item">{phrase("No change in volume")}</span>}
    </span>
  );
}

function MaterialRows({ geo, hot, setHot }: { geo: DiffState; hot: Hot; setHot: (h: Hot) => void }) {
  if (geo.status !== "ready") return null;
  const rows = [
    { which: "added" as const, on: !!geo.diff.added && meaningful(geo.diff.addedVolume), v: geo.diff.addedVolume, icon: SquarePlus, label: "Material added" },
    { which: "removed" as const, on: !!geo.diff.removed && meaningful(geo.diff.removedVolume), v: geo.diff.removedVolume, icon: SquareMinus, label: "Material removed" },
  ].filter((r) => r.on);
  if (!rows.length) return null;
  return (
    <ul className="co-diff-material" aria-label={phrase("Volume")} onMouseLeave={() => setHot(null)}>
      {rows.map((r) => (
        <li
          key={r.which}
          className={cx("co-diff-change", `co-diff-${r.which}`, hot?.kind === "material" && hot.which === r.which && "is-hot")}
          tabIndex={0}
          onMouseEnter={() => setHot({ kind: "material", which: r.which })}
          onFocus={() => setHot({ kind: "material", which: r.which })}
          onBlur={() => setHot(null)}
        >
          <r.icon size={14} aria-hidden="true" className="co-diff-material-icon" />
          <span className="diff-text">{r.label}</span>
          <span className="co-row-aside num">{fmtVolume(r.v)}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- views

const NO_SET: ReadonlySet<string> = new Set();

function asBodies(bs: RegenBody[], prefix: string, role: ViewBody["role"]): ViewBody[] {
  return bs.map((b) => ({ id: `${prefix}${b.id}`, name: b.name, positions: b.positions, indices: b.indices, normals: b.normals, faces: b.faces, edges: b.edges, kind: b.kind, role }));
}

/** What lights up for the hovered row in a view showing `bodies`. */
function highlightsFor(hot: Hot, bodies: ViewBody[]): Highlight[] {
  if (!hot) return [];
  if (hot.kind === "material") {
    const id = hot.which;
    return bodies.some((b) => b.id === id) ? [{ refs: [`body:${id}`], style: "preselect" }] : [];
  }
  const f = hot.item.featureId;
  if (!f) return [];
  const refs = facesOfFeature(bodies, f);
  return refs.length ? [{ refs, style: "preselect" }] : [];
}

/**
 * `controls`: the ViewCube, Views menu and projection chip on every pane (the
 * full view), as in a Component, so a compared model turns and frames the
 * same way; side by side, a turn on either cube is copied to the other pane
 * like any other camera move.
 */
function Views({ geo, mode, hot, p, controls = false }: { geo: DiffState; mode: DiffMode; hot: Hot; p: DiffModalProps; controls?: boolean }) {
  // One camera across the single-view modes, and one shared by both halves of side by side;
  // switching between one view and two fits again, since the frame changes shape.
  const camera = useRef<{ cam: CameraState; panes: number } | null>(null);
  const handles = useRef<(ViewportHandle | null)[]>([null, null]);
  const pushed = useRef<(string | null)[]>([null, null]);
  const syncedSide = useRef(false);
  const paneCount = useRef(mode === "side" ? 2 : 1);
  paneCount.current = mode === "side" ? 2 : 1;
  const ready = geo.status === "ready" ? geo : null;

  const panes = useMemo((): { label: string; bodies: ViewBody[] }[] => {
    if (!ready) return [];
    const { before, after, diff } = ready;
    const added: ViewBody[] = diff.added && meaningful(diff.addedVolume) ? [{ id: "added", name: "Added", positions: diff.added.positions, indices: diff.added.indices, role: "diff-added" }] : [];
    const removed: ViewBody[] = diff.removed && meaningful(diff.removedVolume) ? [{ id: "removed", name: "Removed", positions: diff.removed.positions, indices: diff.removed.indices, role: "diff-removed" }] : [];
    if (mode === "overlay") return [{ label: `${p.fromLabel} → ${p.toLabel}`, bodies: [...asBodies(after, "after-", "diff-unchanged"), ...added, ...removed] }];
    if (mode === "before") return [{ label: p.fromLabel, bodies: asBodies(before, "before-", "normal") }];
    if (mode === "after") return [{ label: p.toLabel, bodies: asBodies(after, "after-", "normal") }];
    return [
      { label: `Before · ${p.fromLabel}`, bodies: [...asBodies(before, "before-", "diff-unchanged"), ...removed] },
      { label: `After · ${p.toLabel}`, bodies: [...asBodies(after, "after-", "diff-unchanged"), ...added] },
    ];
  }, [ready, mode, p.fromLabel, p.toLabel]);

  // Unify initial framing when entering side-by-side mode so Before and After start from one shared pose.
  useEffect(() => {
    pushed.current = [null, null];
    syncedSide.current = mode !== "side" || camera.current?.panes === 2;
    if (mode !== "side" || !ready || syncedSide.current) return;
    const leaderIdx = panes[1]?.bodies.length ? 1 : 0;
    const followerIdx = 1 - leaderIdx;
    let raf = 0;
    let frames = 0;
    const align = () => {
      const leader = handles.current[leaderIdx];
      const follower = handles.current[followerIdx];
      if (leader && follower) {
        const cam = leader.getCamera();
        const key = cam.map((v) => v.toFixed(4)).join(",");
        camera.current = { cam, panes: 2 };
        pushed.current[followerIdx] = key;
        follower.setCamera(cam, false);
        syncedSide.current = true;
        return;
      }
      if (frames++ < 30) raf = requestAnimationFrame(align);
      else syncedSide.current = true;
    };
    raf = requestAnimationFrame(align);
    return () => cancelAnimationFrame(raf);
  }, [mode, ready, panes]);

  // Side by side: a move in one view is copied to the other. The copy fires the other's change
  // callback a frame later; it is recognised by the camera it was given and not sent back.
  const onReady = useCallback(
    (i: number) => (ctx: { onCameraChange(cb: () => void): () => void }) => {
      const mine = handles.current[i];
      const count = paneCount.current;
      if (camera.current && camera.current.panes === count && mine) {
        const key = camera.current.cam.map((v) => v.toFixed(4)).join(",");
        pushed.current[i] = key;
        mine.setCamera(camera.current.cam, false);
      }
      ctx.onCameraChange(() => {
        const me = handles.current[i];
        if (!me) return;
        const cam = me.getCamera();
        const key = cam.map((v) => v.toFixed(4)).join(",");
        if (pushed.current[i] === key) {
          pushed.current[i] = null;
          return;
        }
        if (paneCount.current === 2 && !syncedSide.current) return;
        camera.current = { cam, panes: paneCount.current };
        const other = handles.current[1 - i];
        if (!other) return;
        pushed.current[1 - i] = key;
        other.setCamera(cam, false);
      });
    },
    [],
  );

  if (geo.status === "loading") {
    return (
      <div className="co-diff-views is-busy" role="status">
        <Spinner size={24} />
        <p className="co-hint">{phrase("Regenerating")} {p.fromLabel} and {p.toLabel}…</p>
      </div>
    );
  }
  if (geo.status === "error") {
    return (
      <div className="co-diff-views">
        <EmptyState size="sm" icon={Box} title={phrase("The 3D changes couldn't be shown")} description={geo.error} />
      </div>
    );
  }
  if (geo.offline) {
    return (
      <div className="co-diff-views">
        <EmptyState size="sm" icon={Box} title={phrase("No geometry kernel on this server")} description="The server regenerates both states to compare them. Ask your administrator to configure the geometry service." />
      </div>
    );
  }
  const nothing = !(geo.diff.added && meaningful(geo.diff.addedVolume)) && !(geo.diff.removed && meaningful(geo.diff.removedVolume));
  return (
    <div className={cx("co-diff-views", panes.length > 1 && "is-split")}>
      {panes.map((pane, i) => (
        <section key={`${mode}-${i}`} className="co-diff-pane" aria-label={pane.label}>
          <span className="co-diff-pane-label">{pane.label}</span>
          <Viewport
            ref={(h) => {
              handles.current[i] = h;
            }}
            bodies={pane.bodies}
            hidden={NO_SET}
            selected={NO_SET}
            highlights={highlightsFor(hot, pane.bodies)}
            pickFilter="none"
            pickingEnabled={false}
            onPick={() => undefined}
            onReady={onReady(i)}
            navPreset={p.navPreset}
            theme={p.theme}
            displayMode="shaded-edges"
            originPlanes="never"
            showViewControls={controls}
          />
          {i === 0 && nothing && mode !== "before" && mode !== "after" && <p className="co-diff-note">{phrase("No geometric change in this Component.")}</p>}
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- inline preview

/**
 * The 3D diff in a panel (a review's 3D tab): Overlay at panel width, the
 * legend, and the button that opens the full view with its modes and change
 * list. Both share the regenerated geometry (diff3d.ts).
 */
export function DiffInline(p: Omit<DiffModalProps, "onClose" | "initialMode" | "initialTab">) {
  const changes = useChanges(p);
  const { tabs, tab, setTab, options, known } = useStudioPick(p, changes);
  const [open, setOpen] = useState<DiffMode | null>(null);
  const fingerprint = useMemo(() => diffFingerprint(changes.diff, p.doc, tab), [changes.diff, p.doc, tab]);
  const geo = useDiffGeometry(tab ? { docId: p.docId, branch: p.branch, from: p.from, to: p.to, tab, fingerprint, doc: p.doc } : null);
  if (known && !tabs.length) {
    return <EmptyState size="sm" icon={Box} title={phrase("No Component to compare")} description="The 3D diff compares the geometry of Components. The Changes tab lists everything else." />;
  }
  return (
    <div className="co-diff-inline">
      <div className="co-diff-inline-bar">
        {tabs.length > 1 && <Select aria-label={phrase("Component")} size={24} value={tab || undefined} placeholder={phrase("Component")} onValueChange={setTab} options={options} />}
        <Legend geo={geo} mode="overlay" />
      </div>
      <Views geo={geo} mode="overlay" hot={null} p={{ ...p, onClose: () => undefined }} />
      <div className="co-actions">
        <Button size="sm" icon={Layers} onClick={() => setOpen("overlay")}>
          {phrase("View 3D changes")}
        </Button>
        <Button variant="ghost" size="sm" icon={Columns2} onClick={() => setOpen("side")}>
          {phrase("Side by side")}
        </Button>
      </div>
      {open && <DiffModal {...p} changes={p.changes ?? changes.diff} initialMode={open} initialTab={tab} onClose={() => setOpen(null)} />}
    </div>
  );
}
