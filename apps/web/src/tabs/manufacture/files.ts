/** Files out of the browser: one download, or several as a zip. Pure but for `download`. */
import { strToU8, zipSync, zlibSync } from "fflate";
import type { OutFile } from "@graphicad/ai-core/src/manufacture";

/** The files as one zip, in the order given. */
export function zipFiles(files: readonly OutFile[]): Uint8Array {
  return zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.text)])), { level: 6, mtime: new Date(2026, 0, 1) });
}

/** Deflate for the PDF's pictures. */
export const deflate = (b: Uint8Array): Uint8Array => zlibSync(b, { level: 6 });

/** Saves bytes under a name through the browser. */
export function download(name: string, bytes: Uint8Array | string, mime: string): void {
  const blob = new Blob([typeof bytes === "string" ? bytes : (bytes as Uint8Array<ArrayBuffer>)], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** "Chassis – nest" to "chassis-nest": a name for a download. */
export const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "document";
