/**
 * Uploads with real progress (fetch cannot report upload progress), the
 * analysis and the download of an uploaded file. The types are the subset of
 * @graphicad/protocol the import uses.
 */
import { api, ApiError } from "../api/http";

export interface BlobUploaded {
  hash: string;
  size: number;
  name: string;
  mime: string;
}

type V3 = [number, number, number];

export interface ImportProduct {
  id: string;
  name: string;
  display_name: string;
  kind: "part" | "assembly";
  solids: number;
  shells: number;
  faces: number;
  face_count: number;
  bbox: [V3, V3] | null;
  volume: number | null;
  color: V3 | null;
  instances: number;
}

export interface ImportAnalysis {
  hash: string;
  file_name: string;
  size: number;
  format: "step" | "iges" | "stl";
  unit: string;
  unit_mm: number;
  healed: boolean;
  products: ImportProduct[];
  instances: { path: string; parent: string | null; product: string; name: string; transform: number[] }[];
  leaves: { path: string; product: string; transform: number[]; color: V3 | null }[];
  /** `instances`: what an assembly import places (one per solid of each placed part); `placements`: placed parts in the file. */
  summary: { parts: number; instances: number; placements: number; assemblies: number; solids: number; shells: number; faces: number; bbox: [V3, V3] | null };
  warnings: string[];
  analyze_ms: number;
}

/** POST the raw file; `onProgress(sent, total)` follows the upload. */
export function uploadBlob(docId: string, file: File, onProgress: (sent: number, total: number) => void, signal?: AbortSignal): Promise<BlobUploaded> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/documents/${encodeURIComponent(docId)}/blobs`);
    x.withCredentials = true;
    x.setRequestHeader("x-filename", encodeURIComponent(file.name));
    x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : file.size);
    x.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(x.responseText);
      } catch {
        body = undefined;
      }
      if (x.status >= 200 && x.status < 300) resolve(body as BlobUploaded);
      else reject(new ApiError(x.status, (body as { error?: { message?: string } })?.error?.message ?? x.statusText, body));
    };
    x.onerror = () => reject(new TypeError("Failed to fetch"));
    x.onabort = () => reject(new DOMException("The upload was cancelled", "AbortError"));
    signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(file);
  });
}

export async function analyzeBlob(docId: string, hash: string, heal: boolean, signal?: AbortSignal): Promise<ImportAnalysis> {
  return api<ImportAnalysis>("POST", `/documents/${encodeURIComponent(docId)}/blobs/${hash}/analyze`, { heal }, { signal });
}

export interface ImportVolumes {
  hash: string;
  /** mm³ by product id; parts that are not closed solids are left out. */
  volumes: Record<string, number>;
  /** Every placed part's volume, summed per placement (mm³). */
  placed_mm3: number;
  volume_ms: number;
}

/** The parts' volumes, measured after the analysis has been shown (it leaves them out: measuring is the slow part). */
export async function measureVolumes(docId: string, hash: string, heal: boolean, signal?: AbortSignal): Promise<ImportVolumes> {
  return api<ImportVolumes>("POST", `/documents/${encodeURIComponent(docId)}/blobs/${hash}/analyze`, { heal, volumes: true }, { signal });
}

/** "12.4 cm³", "860 mm³", "1.32 dm³". */
export function formatVolume(mm3: number): string {
  if (!(mm3 > 0)) return "no solid volume";
  if (mm3 >= 1e6) return `${(mm3 / 1e6).toFixed(2)} dm³`;
  if (mm3 >= 1000) return `${(mm3 / 1000).toFixed(1)} cm³`;
  return `${Math.round(mm3)} mm³`;
}

/** Save the original file. */
export function downloadBlob(docId: string, hash: string, name: string) {
  const a = document.createElement("a");
  a.href = `/api/documents/${encodeURIComponent(docId)}/blobs/${hash}`;
  a.download = name || "import.step";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** "12.4 MB", "980 KB". */
export function formatBytes(n: number): string {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10) return `${Math.round(n / (1 << 10))} KB`;
  return `${n} bytes`;
}

/** "millimetre" (STEP), "INCH" (IGES) → "millimetres", "inches". */
export function unitText(u: string): string {
  const s = u.toLowerCase();
  if (!s) return "unknown unit";
  if (s.startsWith("milli") || s === "mm") return "millimetres";
  if (s.startsWith("centi") || s === "cm") return "centimetres";
  if (s.startsWith("inch") || s === "in") return "inches";
  if (s.startsWith("foot") || s === "ft") return "feet";
  if (s === "metre" || s === "meter" || s === "m") return "metres";
  return s;
}
