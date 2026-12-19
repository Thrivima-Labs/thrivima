/**
 * The Relationships view's eager part: its palette command (Mod+Shift+G), a
 * "Links" dock card for the open element (what it reads, what reads it, at
 * which version), and the view itself, loaded in its own chunk the first
 * time it is opened.
 */
import { Network } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { buildRelations } from "@graphicad/ai-core";
import type { DocSession } from "../doc/session";
import { useCommands, useDockPanel } from "../ui";
import type { ShellCommand } from "../shell/commandMeta";
import { phrase } from "../i18n";
import { closeRelations, openRelations, useRelationsRequest } from "./bus";
import { EDGE_WORDS, versionLabel } from "./words";
import "./card.css";

const RelationsView = lazy(() => import("./RelationsView"));

export const RELATIONS_PANEL = "relations";

export interface RelationsHostProps {
  session: DocSession;
  server?: { docId: string; branch: string };
  readOnlyReason?: string;
  activeTab: string | null;
  openTab: (id: string) => void;
}

export function RelationsHost(p: RelationsHostProps) {
  const req = useRelationsRequest();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (req) setLoaded(true);
  }, [req]);
  // A different document: whatever was open was for the other one.
  useEffect(() => () => closeRelations(), [p.session]);

  const commands = useMemo<ShellCommand[]>(
    () => [
      {
        id: "view.relationships",
        label: "Relationships",
        group: "view",
        icon: Network,
        shortcut: "Mod+Shift+G",
        keywords: ["relationship", "relations", "dependencies", "graph", "links", "versions", "scaffold", "master model", "top-down", "data flow", "used by", "where used"],
        description: "Every link in this document as a graph: variables, Derived, instances, drawings, and the version each one reads.",
        run: () => (req ? closeRelations() : openRelations({ focus: p.activeTab ?? undefined })),
      },
    ],
    [req, p.activeTab],
  );
  useCommands("document", commands, [commands]);

  const [, force] = useState(0);
  useEffect(() => p.session.subscribe(() => force((n) => n + 1)), [p.session]);
  const doc = p.session.doc();
  const card = useMemo(() => {
    if (!p.activeTab) return null;
    const g = buildRelations(doc, {});
    const name = new Map(g.nodes.map((n) => [n.id, n.name]));
    return { ins: g.edges.filter((e) => e.to === p.activeTab), outs: g.edges.filter((e) => e.from === p.activeTab), name };
  }, [doc, p.activeTab]);
  const count = card ? card.ins.length + card.outs.length : 0;

  useDockPanel(
    {
      id: RELATIONS_PANEL,
      label: "Links",
      icon: Network,
      group: "document",
      order: 6,
      description: "What this element reads and what reads it, at which version. Opens the Relationships graph.",
      badge: () => count || null,
      badgeLabel: (n) => (n === 1 ? "1 link" : `${n} links`),
      render: () => (
        <div className="rel-card">
          <button type="button" className="rel-card-open" onClick={() => openRelations({ focus: p.activeTab ?? undefined })}>
            <Network size={16} aria-hidden="true" /> {phrase("Open the Relationships graph")}
          </button>
          {card && card.ins.length === 0 && card.outs.length === 0 && <p className="rel-hint">{phrase("This element has no links.")}</p>}
          {card && card.ins.length > 0 && (
            <>
              <h3>{phrase("Reads from")}</h3>
              <ul className="rel-rows">
                {card.ins.map((e) => (
                  <li key={e.id}>
                    <button type="button" className="rel-row" onClick={() => openRelations({ focus: e.from })}>
                      <span className="rel-row-main">
                        <span className="rel-row-name">{card.name.get(e.from) ?? e.from}</span>
                        <span className="rel-row-sub">
                          {EDGE_WORDS[e.kind]}
                          {e.version.mode !== "live" ? ` · ${versionLabel(e)}` : ""}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {card && card.outs.length > 0 && (
            <>
              <h3>{phrase("Feeds")}</h3>
              <ul className="rel-rows">
                {card.outs.map((e) => (
                  <li key={e.id}>
                    <button type="button" className="rel-row" onClick={() => openRelations({ focus: e.to })}>
                      <span className="rel-row-main">
                        <span className="rel-row-name">{card.name.get(e.to) ?? e.to}</span>
                        <span className="rel-row-sub">{EDGE_WORDS[e.kind]}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ),
    },
    [card, count, p.activeTab],
  );

  if (!loaded || !req) return null;
  return (
    <Suspense fallback={null}>
      <RelationsView session={p.session} server={p.server} readOnlyReason={p.readOnlyReason} activeTab={p.activeTab} request={req} onClose={closeRelations} openTab={p.openTab} />
    </Suspense>
  );
}
