/**
 * What the relationship graph needs from the server beyond the document
 * (ai-core relations/graph.ts RelOptions), for get_relationships,
 * waive_relation_issue and get_dependencies' document scope over MCP: each
 * linked document's versions and name, this document's own versions, and the
 * documents that use this one (`GET /documents/{id}/used-by`).
 *
 * Every fetch is best effort: a document the caller cannot open, or a server
 * without the used-by index (404), leaves that part out and the graph is
 * still built from what is known.
 */
import { buildRelations, type Document, type RelOptions, type VersionRow } from "@graphicad/ai-core";
import type { Rest } from "./rest";

/** Linked documents looked up per call: a document linking more than this many is rare, and each costs two requests. */
const MAX_LINKED = 24;

const rows = (vs: { id: string; name: string; created_at?: number }[]): VersionRow[] => vs.map((v) => ({ id: v.id, name: v.name, created_at: v.created_at ?? 0 }));

export async function relationOptionsFor(rest: Rest, doc: Document): Promise<RelOptions> {
  const linked = [...new Set(buildRelations(doc).nodes.filter((n) => n.kind === "external" && n.document).map((n) => n.document!))].slice(0, MAX_LINKED);
  const versions: Record<string, VersionRow[]> = {};
  const documentNames: Record<string, string> = {};
  const [own, usedBy] = await Promise.all([
    rest.versions(doc.id).then(rows, () => undefined),
    rest.usedBy(doc.id).catch(() => undefined),
    ...linked.map(async (id) => {
      const [vs, info] = await Promise.all([rest.versions(id).catch(() => null), rest.document(id).catch(() => null)]);
      if (vs) versions[id] = rows(vs);
      if (info?.name) documentNames[id] = info.name;
    }),
  ]);
  return {
    versions,
    documentNames,
    ...(own ? { ownVersions: own } : {}),
    ...(usedBy ? { usedBy: usedBy.used_by ?? [], usedByHidden: usedBy.hidden ?? 0 } : {}),
  };
}
