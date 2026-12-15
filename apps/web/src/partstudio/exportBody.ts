/**
 * Per-body mesh downloads from the Component view, and the labels the
 * right-click Export submenu uses. Exact STEP / high-quality STL go through
 * the server when the tab provides `onExactExport`.
 */
import { zipSync } from "fflate";
import { binaryStl, threeMfModel, zip3mf, type ExportMesh } from "../tabs/meshFiles";
import { download, MIME, safeFileName } from "../tabs/exports";
import { displayPartName, type PartProps } from "./partProps";
import type { RegenBody } from "./regen";

export type BodyExportKind = "stl" | "stl-fine" | "3mf" | "step";

export function meshOf(body: Pick<RegenBody, "name" | "positions" | "indices">, name: string): ExportMesh {
  return { name, positions: body.positions, indices: body.indices ?? null };
}

export function canMeshExport(body: { positions?: Float32Array; indices?: Uint32Array | null } | undefined): boolean {
  return !!body && (body.positions?.length ?? 0) >= 9 && (body.indices == null || body.indices.length >= 3);
}

export function fileBase(body: Pick<RegenBody, "id" | "name">, props?: PartProps): string {
  return safeFileName(displayPartName(body.name, props), `part-${body.id}`);
}

/** Viewport tessellation — fast, but holes look faceted. */
export function downloadBodyMesh(body: Pick<RegenBody, "id" | "name" | "positions" | "indices">, kind: "stl" | "3mf", props?: PartProps): void {
  const name = fileBase(body, props);
  const mesh = meshOf(body, name);
  if (kind === "stl") {
    download(new Blob([binaryStl([mesh]) as BlobPart], { type: MIME.stl }), `${name}.stl`);
    return;
  }
  download(new Blob([zip3mf(threeMfModel([mesh])) as BlobPart], { type: MIME.threeMf }), `${name}.3mf`);
}

/** One file per part for a set of parts: what a print shop or a slicer wants, each named, each in its own frame. */
export interface PartFile {
  name: string;
  /** How many the assembly uses: 1 in a Component. Over 1 it goes in the file name ("Bracket x4.stl"). */
  count: number;
  mesh: Pick<ExportMesh, "positions" | "indices">;
}

/** File names for `files`, made unique without losing a count: "Leg x2.stl", "Leg (2) x2.stl". */
export function partFileNames(files: readonly PartFile[], ext: string): string[] {
  const used = new Set<string>();
  return files.map((f) => {
    const base = safeFileName(f.name, "part");
    const tail = f.count > 1 ? ` x${f.count}` : "";
    let n = `${base}${tail}.${ext}`;
    for (let k = 2; used.has(n.toLowerCase()); k++) n = `${base} (${k})${tail}.${ext}`;
    used.add(n.toLowerCase());
    return n;
  });
}

/**
 * Each part as its own STL in one zip, or each as its own object in one 3MF (slicers lay them out
 * on the plate). Every part stays in its own frame, as modelled.
 */
export function partFilesArchive(files: readonly PartFile[], kind: "stl-zip" | "3mf"): { data: Uint8Array; ext: "zip" | "3mf"; mime: string } {
  if (kind === "3mf") {
    const names = partFileNames(files, "3mf").map((n) => n.replace(/\.3mf$/, ""));
    // One object per part, a part used several times that many times, laid out in rows so none overlap.
    const meshes = layOut(files.flatMap((f, k) => Array.from({ length: Math.max(1, f.count) }, () => ({ name: names[k], positions: f.mesh.positions, indices: f.mesh.indices ?? null }))));
    return { data: zip3mf(threeMfModel(meshes)), ext: "3mf", mime: MIME.threeMf };
  }
  const names = partFileNames(files, "stl");
  const entries: Record<string, Uint8Array> = {};
  files.forEach((f, k) => {
    entries[names[k]] = binaryStl([{ name: names[k], positions: f.mesh.positions, indices: f.mesh.indices ?? null }]);
  });
  // STLs are mostly float noise: level 1 saves time for nearly the same size.
  return { data: zipSync(entries, { level: 1 }), ext: "zip", mime: "application/zip" };
}

/** Moves `meshes` side by side on the XY plane, resting on z = 0, in rows about 250 mm wide with 5 mm gaps. */
function layOut(meshes: ExportMesh[]): ExportMesh[] {
  const GAP = 5, ROW = 250;
  let x = 0, y = 0, rowDepth = 0;
  return meshes.map((m) => {
    const P = m.positions;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i++) {
      const a = i % 3;
      if (P[i] < lo[a]) lo[a] = P[i];
      if (P[i] > hi[a]) hi[a] = P[i];
    }
    const w = hi[0] - lo[0], d = hi[1] - lo[1];
    if (x > 0 && x + w > ROW) {
      x = 0;
      y += rowDepth + GAP;
      rowDepth = 0;
    }
    const shift = [x - lo[0], y - lo[1], -lo[2]];
    const out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i++) out[i] = P[i] + shift[i % 3];
    x += w + GAP;
    rowDepth = Math.max(rowDepth, d);
    return { ...m, positions: out };
  });
}

/** Downloads `files` as `<base>.zip` (one STL each) or `<base>.3mf`. */
export function downloadPartFiles(files: readonly PartFile[], kind: "stl-zip" | "3mf", base: string): void {
  const a = partFilesArchive(files, kind);
  download(new Blob([a.data as BlobPart], { type: a.mime }), `${safeFileName(base, "parts")}.${a.ext}`);
}
