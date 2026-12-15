/**
 * STEP export of an assembly with its product structure: the server
 * regenerates every Component the instances use and writes one product per
 * part, placed by each instance, with the folders as sub-assemblies (gc-features
 * `assembly_step`). Exact B-rep needs the server's geometry kernel, so local
 * mode lists the format disabled. Assemblies are written as AP214 with shared
 * parts, the structure other CAD tools expect on import.
 */
import { importDocument } from "../../import/bus";
import { exportFile } from "../../partstudio/exportFile";

export const STEP_LOCAL_REASON = "Requires a Thrivima server";

/** The open server document and branch, or null in local mode. Routes are `#/d/<doc>/<branch>/<tab>`. */
export function stepServer(hash = typeof window === "undefined" ? "" : window.location.hash): { docId: string; branch: string } | null {
  const doc = importDocument();
  if (!doc) return null;
  const route = hash.replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean).map(decodeURIComponent);
  const branch = route[0] === "d" && route[1] === doc.docId && route[2] ? route[2] : "main";
  return { docId: doc.docId, branch };
}

/** Why the assembly cannot be exported as STEP now, or null. */
export function assemblyStepReason(instances: number): string | null {
  if (!stepServer()) return STEP_LOCAL_REASON;
  return instances ? null : "Insert a part first.";
}

/** Downloads `<document>.step` of assembly tab `tabId` (rejects with the server's message, which the Export menu toasts). */
export async function exportAssemblyStep(tabId: string): Promise<void> {
  const s = stepServer();
  if (!s) throw new Error(STEP_LOCAL_REASON);
  await exportFile(s.docId, s.branch, tabId, "step");
}
