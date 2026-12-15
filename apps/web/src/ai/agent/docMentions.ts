/**
 * @-mentions of other documents: typing "@gear" in the Assistant also offers
 * the user's documents whose names match, and their Components and
 * Assemblies, so a message can point at "@Gearbox › Housing" exactly. The ref
 * is `doc:<document id>` or `doc:<document id>/tab:<tab id>`; the tools that
 * reach other documents (accountTools.ts, add_derived, insert_instance) take
 * those ids.
 *
 * Asked of the server as the user types (two characters or more), a few
 * documents at a time; heads are kept a minute.
 */
import { Box, Boxes, FileText } from "lucide-react";
import { api } from "../../api/http";
import type { DocInfo } from "../../api/types";
import { orderedTabs, type Document } from "../../doc/types";
import type { Mention } from "./mentions";

export const DOC_REF = "doc:";
export const isDocRef = (ref: string) => ref.startsWith(DOC_REF);
export const DOC_GROUP = "Other documents";

const heads = new Map<string, { at: number; doc: Promise<Document | null> }>();
const TTL = 60_000;

function head(id: string): Promise<Document | null> {
  const hit = heads.get(id);
  if (hit && Date.now() - hit.at < TTL) return hit.doc;
  const doc = api<{ doc: Document }>("GET", `/documents/${encodeURIComponent(id)}/branches/main`).then((r) => r.doc, () => null);
  heads.set(id, { at: Date.now(), doc });
  return doc;
}

/** The mentions of documents (other than `current`) matching `query`, with their Components and Assemblies. */
export async function documentMentions(query: string, current: string | undefined, signal?: AbortSignal): Promise<Mention[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const list = await api<DocInfo[]>("GET", `/documents?limit=5&q=${encodeURIComponent(q)}`, undefined, { signal });
  const out: Mention[] = [];
  for (const d of list.filter((x) => x.id !== current)) {
    const doc = await head(d.id);
    if (signal?.aborted) return [];
    const tabs = doc ? orderedTabs(doc).filter((t) => t.kind.type === "part_studio" || t.kind.type === "assembly") : [];
    const comps = tabs.filter((t) => t.kind.type === "part_studio").length;
    out.push({
      ref: `${DOC_REF}${d.id}`,
      label: d.name,
      kind: "Document",
      group: DOC_GROUP,
      icon: FileText,
      detail: `${d.project_name} · ${comps} Component${comps === 1 ? "" : "s"}${tabs.length > comps ? ` · ${tabs.length - comps} Assembl${tabs.length - comps === 1 ? "y" : "ies"}` : ""}`,
    });
    for (const t of tabs.slice(0, 8)) {
      const asm = t.kind.type === "assembly";
      out.push({ ref: `${DOC_REF}${d.id}/tab:${t.id}`, label: `${d.name} › ${t.name}`, kind: asm ? "Assembly" : "Component", group: DOC_GROUP, icon: asm ? Boxes : Box, detail: `in ${d.name}` });
    }
  }
  return out;
}
