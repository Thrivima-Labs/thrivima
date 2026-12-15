/**
 * Solids for signed-out guests (shell/guest.tsx). A guest's documents live in
 * the browser, so each rebuild posts the whole document to the server's guest
 * endpoint (`POST /api/guest/regenerate`, gc-server api/guest.rs), which
 * builds it with the kernel and keeps nothing. Used only when the server says
 * it offers this (`guest_geometry` in /api/health, GC_GUEST_GEOMETRY).
 *
 * No body cache across requests: the server answers every body in full.
 * Imports, derived parts, exports and analyses still need an account.
 */
import type { Document } from "../doc/types";
import { withPartNames } from "./partNames";
import type { RegenOptions, RegenProvider, RegenResult } from "./regen";
import { mergeBodies } from "./regenCache";
import { fetchDecoded } from "./serverRegen";

export function guestRegen(): RegenProvider {
  return {
    // The server applies a feature dialog's draft to its copy, as it does for a branch.
    previews: true,
    async regen(doc: Document, tab: string, rollback?: string | null, configuration?: string | null, opts?: RegenOptions): Promise<RegenResult> {
      const signal = opts?.signal;
      const got = await fetchDecoded(
        "/guest/regenerate",
        { document: doc, tab_id: tab, rollback: rollback ?? undefined, configuration: configuration ?? undefined, preview: opts?.preview?.length ? opts.preview : undefined },
        signal,
      );
      if (signal?.aborted) throw new DOMException("The regeneration was superseded", "AbortError");
      const r = got.decoded;
      if (r.status === "not_configured") return { bodies: [], features: {}, planes: {}, offline: true, message: "This server has no geometry kernel configured." };
      const merged = mergeBodies(r.bodies, new Map(), r.rest.planes);
      return { bodies: withPartNames(merged.bodies, doc, tab), ...r.rest, planes: merged.planes };
    },
  };
}
