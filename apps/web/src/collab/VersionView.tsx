/**
 * A saved version, open read-only (plan 4.10 task 9, D-16): a banner says
 * which version this is and offers what people do with an old state:
 * Restore it on the current branch, Branch from here, or Compare with the
 * branch. Below, the version's Components: their features in order, and the
 * geometry the server regenerates at that version. Nothing here edits.
 */
import { phrase } from "../i18n";
import { ArchiveRestore, Box, Eye, GitBranchPlus, GitCompare, Milestone } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/http";
import type { Version } from "../api/types";
import { type Document, orderedFeatures, orderedTabs } from "../doc/types";
import type { RegenBody } from "../partstudio/regen";
import { serverRegen } from "../partstudio/serverRegen";
import { Badge, Button, Dialog, EmptyState, friendlyError, plural, runCommand, Spinner } from "../ui";
import { elementKindIcon, featureKindIcon } from "../ui/icons/cad/core";
import type { NavPreset } from "../viewport/navigation";
import type { ViewBody } from "../viewport/types";
import { Viewport } from "../viewport/Viewport";
import { RelTime } from "./bits";
import { cx } from "./cx";
import { rovingKeys } from "./rowMenu";

export interface VersionViewProps {
  docId: string;
  /** The open branch: Restore and Compare act on it. */
  branch: string;
  version: Version;
  canEdit: boolean;
  theme: "dark" | "light";
  navPreset: NavPreset;
  onClose: () => void;
}

const NO_SET: ReadonlySet<string> = new Set();

export function VersionView({ docId, branch, version: v, canEdit, theme, navPreset, onClose }: VersionViewProps) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tabId, setTabId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setDoc(null);
    setError(null);
    setTabId(null);
    api<Version & { doc: Document }>("GET", `/documents/${docId}/versions/${encodeURIComponent(v.id)}`).then(
      (x) => alive && setDoc(x.doc),
      (e) => alive && setError(friendlyError(e)),
    );
    return () => {
      alive = false;
    };
  }, [docId, v.id]);
  const tabs = useMemo(() => (doc ? orderedTabs(doc) : []), [doc]);
  const tab = tabs.find((t) => t.id === tabId) ?? tabs.find((t) => t.kind.type === "part_studio") ?? tabs[0];

  // Leave the dialog before a command opens its own (Branch from here asks for a name).
  const then = (cmd: string) => () => {
    onClose();
    requestAnimationFrame(() => runCommand(cmd, { versionId: v.id }));
  };
  const noEdit = "You can view this document but not edit it";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${v.name} · read-only`} size={800} className="co-version-dialog">
      <div className="co-version-banner" role="status">
        <Eye className="co-version-banner-icon" size={16} aria-hidden="true" />
        <div className="co-version-banner-text">
          <p>
            {phrase("You are looking at")} <b>{v.name}</b>, saved from {v.branch_name} by {v.created_by.name} <RelTime t={v.created_at} />. A version never changes.
          </p>
          {v.description && <p className="co-hint">{v.description}</p>}
        </div>
        <div className="co-version-banner-actions">
          <Button size="sm" icon={GitCompare} onClick={then("version.compare")}>
            {phrase("Compare with")} {branch}
          </Button>
          <Button size="sm" icon={GitBranchPlus} disabled={!canEdit} disabledReason={noEdit} onClick={then("version.branch")}>
            {phrase("Branch from here")}
          </Button>
          <Button variant="primary" size="sm" icon={ArchiveRestore} disabled={!canEdit} disabledReason={noEdit} onClick={then("version.restore")}>
            {phrase("Restore on")} {branch}
          </Button>
        </div>
      </div>
      <div className="co-version-main">
        <nav className="co-version-side" aria-label={`${v.name} contents`}>
          {error ? (
            <p className="co-error" role="alert">
              {error}
            </p>
          ) : !doc ? (
            <p className="co-hint co-diff-side-pad">{phrase("Opening")} {v.name}…</p>
          ) : (
            <>
              <ul className="co-version-tabs" aria-label={phrase("Tabs")} onKeyDown={rovingKeys("button")}>
                {tabs.map((t, i) => {
                  const Glyph = elementKindIcon(t.kind.type);
                  const on = t.id === tab?.id;
                  return (
                    <li key={t.id}>
                      <button type="button" className={cx("ui-row ui-row--flat co-row-button", on && "is-selected")} aria-current={on || undefined} tabIndex={on || (!tab && i === 0) ? 0 : -1} onClick={() => setTabId(t.id)}>
                        <Glyph className="co-row-icon" size={16} aria-hidden="true" />
                        <span className="co-row-title">{t.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {tab?.kind.type === "part_studio" && (
                <section className="co-version-features" aria-label={`Features of ${tab.name}`}>
                  <h3 className="co-diff-side-title">
                    {phrase("Features")}
                    <span className="co-block-count num">{Object.keys(tab.kind.features).length}</span>
                  </h3>
                  <ol className="co-version-feature-list">
                    {orderedFeatures(tab.kind).map((f) => {
                      const Glyph = featureKindIcon(f.kind, f.params.operation?.t === "choice" ? f.params.operation.v : undefined);
                      return (
                        <li key={f.id} className={cx("co-version-feature", f.suppressed && "is-suppressed")}>
                          <Glyph size={16} aria-hidden="true" className="co-row-icon" />
                          <span className="co-row-title">{f.name}</span>
                          {f.suppressed && (
                            <Badge size="sm" tone="neutral">
                              {phrase("Suppressed")}
                            </Badge>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              )}
            </>
          )}
        </nav>
        <VersionGeometry key={`${v.id}:${tab?.id ?? ""}`} docId={docId} branch={branch} version={v} doc={doc} error={error} tabId={tab?.kind.type === "part_studio" ? tab.id : null} tabName={tab?.name ?? ""} theme={theme} navPreset={navPreset} />
      </div>
    </Dialog>
  );
}

function VersionGeometry({ docId, branch, version, doc, error, tabId, tabName, theme, navPreset }: { docId: string; branch: string; version: Version; doc: Document | null; error: string | null; tabId: string | null; tabName: string; theme: "dark" | "light"; navPreset: NavPreset }) {
  const [state, setState] = useState<{ bodies: RegenBody[]; offline?: boolean } | { error: string } | null>(null);
  useEffect(() => {
    if (!tabId || !doc) return;
    let alive = true;
    setState(null);
    serverRegen(docId, branch, `version:${version.id}`)
      .regen(doc, tabId)
      .then(
        (r) => alive && setState({ bodies: r.bodies, offline: r.offline }),
        (e) => alive && setState({ error: friendlyError(e) }),
      );
    return () => {
      alive = false;
    };
  }, [docId, branch, version.id, doc, tabId]);
  const bodies = useMemo<ViewBody[]>(() => (state && "bodies" in state ? state.bodies : []), [state]);
  if (error) {
    return (
      <div className="co-diff-views">
        <EmptyState size="sm" icon={Box} title={phrase("This version couldn't be opened")} description={error} />
      </div>
    );
  }
  if (!tabId) {
    return (
      <div className="co-diff-views">
        <EmptyState size="sm" icon={Box} title={doc ? `${tabName} has no 3D view here` : "Opening the version…"} description={doc ? "Open a Component on the left to see its geometry at this version." : undefined} />
      </div>
    );
  }
  if (!state) {
    return (
      <div className="co-diff-views is-busy" role="status">
        <Spinner size={24} />
        <p className="co-hint">{phrase("Regenerating")} {tabName} at {version.name}…</p>
      </div>
    );
  }
  if ("error" in state || state.offline) {
    return (
      <div className="co-diff-views">
        <EmptyState size="sm" icon={Box} title={phrase("The geometry couldn't be shown")} description={"error" in state ? state.error : "This server has no geometry kernel configured."} />
      </div>
    );
  }
  return (
    <div className="co-diff-views">
      <section className="co-diff-pane" aria-label={`${tabName} at ${version.name}`}>
        <span className="co-diff-pane-label">
          <Milestone size={14} aria-hidden="true" /> {version.name} · {plural(bodies.length, "part", "parts")}
        </span>
        <Viewport bodies={bodies} hidden={NO_SET} selected={NO_SET} pickFilter="none" pickingEnabled={false} onPick={() => undefined} navPreset={navPreset} theme={theme} displayMode="shaded-edges" originPlanes="never" />
      </section>
    </div>
  );
}
