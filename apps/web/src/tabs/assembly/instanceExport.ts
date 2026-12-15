/**
 * Export parts straight from an assembly, each as its own file: right-click
 * an instance for its part (STL, 3MF, or the server's exact STEP and fine STL,
 * in the part's own frame, ready to print), several for one file per part,
 * and the Export menu for every part the assembly uses. A part used several
 * times is written once with its count in the name ("Knee cap x4.stl"):
 * that is the print list. "As placed" writes the selection where it stands.
 */
import { Download } from "lucide-react";
import { canMeshExport, downloadPartFiles, type PartFile } from "../../partstudio/exportBody";
import { exportFile } from "../../partstudio/exportFile";
import type { RegenBody } from "../../partstudio/regen";
import type { MenuItem } from "../../ui";
import { friendlyError } from "../../ui/format/errors";
import { binaryStl, threeMfModel, zip3mf } from "../meshFiles";
import { download, MIME, safeFileName } from "../exports";
import { offWhen } from "../offWhen";
import { displayName, placed, type Instance } from "./model";
import { STEP_LOCAL_REASON, stepServer } from "./stepExport";

export interface AssemblyPartFile extends PartFile {
  inst: Instance;
  body: RegenBody;
}

/** The distinct parts `list` uses (suppressed instances, sub-assemblies and surfaces left out), with how many of each. */
export function assemblyPartFiles(
  list: readonly Instance[],
  bodyOf: (i: Instance) => RegenBody | undefined,
  nameOf: (i: Instance, body: RegenBody) => string,
  keyOf: (i: Instance) => string,
): AssemblyPartFile[] {
  const out = new Map<string, AssemblyPartFile>();
  for (const inst of list) {
    if (inst.suppressed || inst.kind === "assembly") continue;
    const body = bodyOf(inst);
    if (!body || body.kind === "surface" || !canMeshExport(body)) continue;
    const key = `${keyOf(inst)}/${inst.source.part}/${inst.source.configuration ?? ""}`;
    const f = out.get(key);
    if (f) f.count++;
    else out.set(key, { inst, body, name: nameOf(inst, body), count: 1, mesh: body });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Why the server cannot export this part exactly, or null. */
export function exactPartReason(inst: Instance): string | null {
  if (!stepServer()) return STEP_LOCAL_REASON;
  if (inst.source.version !== undefined) return "This part comes from another document: open it there to export it exactly.";
  if (inst.source.configuration) return "Exact export uses the default configuration: export this one from its Component.";
  return null;
}

type Toast = (t: { tone?: "danger"; title: string; description?: string }) => void;

/** The instance menu's Export submenu for `list`, or null when nothing in it has a solid to write. */
export function instanceExportMenu(
  list: readonly Instance[],
  files: readonly AssemblyPartFile[],
  bodyOf: (i: Instance) => RegenBody | undefined,
  toast: Toast,
): MenuItem | null {
  if (!files.length) return null;
  const fail = (e: unknown) => toast({ tone: "danger", title: "Export failed", description: friendlyError(e, { 403: "You don't have permission to export this document.", fallback: "The file could not be written." }) });
  const asPlaced = (kind: "stl" | "3mf") => {
    const meshes = list.flatMap((i) => {
      const b = i.suppressed || i.kind === "assembly" ? undefined : bodyOf(i);
      return b && b.kind !== "surface" && canMeshExport(b) ? [{ name: displayName(i.name), positions: placed(b.positions, i.transform), indices: b.indices ?? null }] : [];
    });
    const base = safeFileName(list.length === 1 ? `${files[0].name} placed` : `${list.length} parts placed`, "parts");
    if (kind === "stl") download(new Blob([binaryStl(meshes) as BlobPart], { type: MIME.stl }), `${base}.stl`);
    else download(new Blob([zip3mf(threeMfModel(meshes)) as BlobPart], { type: MIME.threeMf }), `${base}.3mf`);
  };
  const items: MenuItem[] = [];
  if (files.length === 1) {
    const f = files[0];
    const exact = exactPartReason(f.inst);
    // In the part's own frame, as modelled: the way a slicer or another CAD tool wants it.
    const one = { name: f.name, positions: f.body.positions, indices: f.body.indices ?? null };
    const server = (format: "stl" | "step", quality?: "fine") => {
      const s = stepServer();
      if (!s) return;
      exportFile(s.docId, s.branch, f.inst.source.tab, format, { bodyId: f.inst.source.part, fileName: safeFileName(f.name, "part"), ...(quality ? { quality } : {}) }).catch(fail);
    };
    items.push(
      { kind: "label", label: f.count > 1 ? `${f.name} (×${f.count} here)` : f.name },
      { label: "STL", icon: Download, onSelect: () => download(new Blob([binaryStl([one]) as BlobPart], { type: MIME.stl }), `${safeFileName(f.name, "part")}.stl`) },
      { label: "STL (high quality)", onSelect: () => server("stl", "fine"), ...offWhen(exact) },
      { label: "3MF", onSelect: () => download(new Blob([zip3mf(threeMfModel([one])) as BlobPart], { type: MIME.threeMf }), `${safeFileName(f.name, "part")}.3mf`) },
      { label: "STEP", onSelect: () => server("step"), ...offWhen(exact) },
    );
  } else {
    const total = files.reduce((n, f) => n + f.count, 0);
    items.push(
      { kind: "label", label: `${files.length} different part${files.length === 1 ? "" : "s"}${total > files.length ? `, ${total} in all` : ""}` },
      { label: "Each part as STL (.zip)", icon: Download, onSelect: () => downloadPartFiles(files, "stl-zip", `${list.length} parts`) },
      { label: "Each part in one 3MF", onSelect: () => downloadPartFiles(files, "3mf", `${list.length} parts`) },
    );
  }
  items.push(
    { kind: "separator" },
    { label: "As placed in the assembly (STL)", onSelect: () => asPlaced("stl") },
    { label: "As placed in the assembly (3MF)", onSelect: () => asPlaced("3mf") },
  );
  return { kind: "submenu", label: files.length === 1 ? "Export part" : `Export ${files.length} parts`, icon: Download, items };
}
