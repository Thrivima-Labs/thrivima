/**
 * Geometry for a published document (shell/public): the server rebuilds the
 * stored document's tab (`POST /api/public/documents/{id}/regenerate`,
 * gc-server api/public.rs), sharing its editors' warm cache. Read-only, so
 * no previews. A view-only link's page does the same through the link
 * (`POST /api/share/{token}/regenerate`).
 */
import type { Document } from "../doc/types";
import { withPartNames } from "./partNames";
import type { RegenOptions, RegenProvider, RegenResult } from "./regen";
import { mergeBodies } from "./regenCache";
import { fetchDecoded } from "./serverRegen";

export const publicRegen = (docId: string): RegenProvider => viewerRegen(`/public/documents/${encodeURIComponent(docId)}/regenerate`);

export const shareLinkRegen = (token: string): RegenProvider => viewerRegen(`/share/${encodeURIComponent(token)}/regenerate`);

function viewerRegen(path: string): RegenProvider {
  return {
    async regen(doc: Document, tab: string, _rollback?: string | null, configuration?: string | null, opts?: RegenOptions): Promise<RegenResult> {
      const signal = opts?.signal;
      const got = await fetchDecoded(path, { tab_id: tab, configuration: configuration ?? undefined }, signal);
      if (signal?.aborted) throw new DOMException("The regeneration was superseded", "AbortError");
      const r = got.decoded;
      if (r.status === "not_configured") return { bodies: [], features: {}, planes: {}, offline: true, message: "This server has no geometry kernel configured." };
      const merged = mergeBodies(r.bodies, new Map(), r.rest.planes);
      return { bodies: withPartNames(merged.bodies, doc, tab), ...r.rest, planes: merged.planes };
    },
  };
}
