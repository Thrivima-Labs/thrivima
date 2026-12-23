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

const PATH = "/guest/regenerate";
type Answer = Awaited<ReturnType<typeof fetchDecoded>>;
let ahead: { tab: string; same: (doc: Document) => boolean; answer: Promise<Answer | null> } | null = null;

/**
 * Asks for a design's solids before its page is there to do so (a ready-made design, at the tap): the page's first
 * rebuild takes this answer if `same` still says it is the same design. One that failed is as if never asked.
 */
export function regenAhead(doc: Document, tab: string, same: (doc: Document) => boolean): void {
  ahead = { tab, same, answer: fetchDecoded(PATH, { document: doc, tab_id: tab }).catch(() => null) };
}

export function guestRegen(): RegenProvider {
  return {
    // The server applies a feature dialog's draft to its copy, as it does for a branch.
    previews: true,
    async regen(doc: Document, tab: string, rollback?: string | null, configuration?: string | null, opts?: RegenOptions): Promise<RegenResult> {
      const signal = opts?.signal;
      // Others rebuild meanwhile (the pictures on the home): it is kept for the design it is of.
      const first = ahead && !rollback && !configuration && !opts?.preview?.length && ahead.tab === tab && ahead.same(doc) ? ahead : null;
      if (first) ahead = null;
      const early = await first?.answer;
      const got = early ?? await fetchDecoded(
        PATH,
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
