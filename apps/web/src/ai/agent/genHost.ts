/**
 * Generative design for the Assistant (ai-core gen/tools.ts) on the open
 * server document. Studies run on the server; apply asks the server to store
 * the candidate's mesh and hand back the op, then stages that op in this
 * request's transaction, so the new tab lands in the same single undo step
 * as everything else the Assistant did. STL exports download.
 */
import type { Op } from "@graphicad/ai-core";
import type { GenHost, GenStatus } from "@graphicad/ai-core/src/gen/tools";
import type { ParametricHost, ParametricStatus } from "@graphicad/ai-core/src/gen/parametricTools";
import { api } from "../../api/http";
import { download } from "../../tabs/exports";
import type { AgentTransaction } from "./transaction";

export function genHostFor(tx: AgentTransaction, server: { docId: string; branch: string }, save: (blob: Blob, name: string) => void = download): GenHost {
  const base = `/documents/${server.docId}`;
  const sid = (id: string) => `${base}/gen-studies/${encodeURIComponent(id)}`;
  return {
    createStudy: (body) => api<GenStatus>("POST", `${base}/branches/${encodeURIComponent(server.branch)}/gen/studies`, { ...body, tab: (body.tab as string | undefined) ?? tx.tabId() }),
    run: (id, waitMs) => api<GenStatus>("POST", `${sid(id)}/run?wait_ms=${waitMs}`, {}),
    status: (id, waitMs, full) => api<GenStatus>("GET", `${sid(id)}?wait_ms=${waitMs}${full ? "&full=true" : ""}`),
    explain: (id, cid) => api("GET", `${sid(id)}/candidates/${encodeURIComponent(cid)}/explain`),
    async apply(id, cid, name) {
      const r = await api<{ op: Op; tab_id: string; tab_name: string; candidate: Record<string, unknown> }>("POST", `${sid(id)}/candidates/${encodeURIComponent(cid)}/apply`, { stage: true, ...(name ? { name } : {}) });
      const c = r.candidate as { mass_g?: number; safety_factor?: number };
      const out = await tx.apply(r.op, { kind: "add", label: `Added ${r.tab_name} (${c.mass_g?.toFixed(1)} g, safety factor ${c.safety_factor?.toFixed(2)})` });
      if (!out.ok) throw new Error(out.error ?? "the new tab could not be added");
      return { tab_id: r.tab_id, tab_name: r.tab_name, candidate: r.candidate, undo: "the new tab is part of this request's single undo step" };
    },
    async stl(id, cid) {
      const r = await fetch(`/api${sid(id)}/candidates/${encodeURIComponent(cid)}/stl`, { credentials: "include" });
      if (!r.ok) throw new Error(`STL export failed (${r.status})`);
      return { bytes: new Uint8Array(await r.arrayBuffer()), filename: `${id}-${cid}.stl` };
    },
    download: (bytes, name) => save(new Blob([bytes as BlobPart], { type: "model/stl" }), name),
  };
}

export function parametricHostFor(tx: AgentTransaction, server: { docId: string; branch: string }): ParametricHost {
  const base = `/documents/${server.docId}`;
  const br = encodeURIComponent(server.branch);
  const sid = (id: string) => `${base}/parametric-studies/${encodeURIComponent(id)}`;
  return {
    discoverParametricVars: (tab) => api<Record<string, unknown>>("GET", `${base}/branches/${br}/parametric/discover?tab=${encodeURIComponent(tab ?? tx.tabId())}`),
    createParametricStudy: (body) => api<ParametricStatus>("POST", `${base}/branches/${br}/gen/parametric-studies`, { ...body, tab: (body.tab as string | undefined) ?? tx.tabId() }),
    runParametric: (id, waitMs) => api<ParametricStatus>("POST", `${sid(id)}/run?wait_ms=${waitMs}`, {}),
    parametricStatus: (id, waitMs, full) => api<ParametricStatus>("GET", `${sid(id)}?wait_ms=${waitMs}${full ? "&full=true" : ""}`),
    async applyParametric(id, cid, opts) {
      const r = await api<{ op: Op; mode: string; tab_id: string; configuration?: string; candidate: Record<string, unknown>; parameters: Record<string, unknown> }>(
        "POST",
        `${sid(id)}/candidates/${encodeURIComponent(cid)}/apply`,
        { stage: true, ...(opts?.mode ? { mode: opts.mode } : {}), ...(opts?.name ? { name: opts.name } : {}) },
      );
      const c = r.candidate as { mass_g?: number; unit_cost_usd?: number };
      const label = r.mode === "configuration"
        ? `Saved configuration ${r.configuration ?? cid} (${c.mass_g?.toFixed(1)} g, $${c.unit_cost_usd?.toFixed(2)})`
        : `Applied Pareto ${cid} parameters (${c.mass_g?.toFixed(1)} g, $${c.unit_cost_usd?.toFixed(2)})`;
      const out = await tx.apply(r.op, { kind: "edit", label });
      if (!out.ok) throw new Error(out.error ?? "could not apply parametric candidate");
      return { mode: r.mode, tab_id: r.tab_id, configuration: r.configuration, candidate: r.candidate, parameters: r.parameters, undo: "one undo step restores all previous parameters" };
    },
  };
}
