import { ApiError } from "../api/http";
import { safeFileName } from "../tabs/exports";

export type ExportFileFormat = "step" | "stl" | "glb" | "dxf" | "flat_svg" | "flat_json";

function extForFormat(format: ExportFileFormat): string {
  if (format === "flat_svg") return "svg";
  if (format === "flat_json") return "json";
  return format;
}

/** Parse RFC 5987 `filename*=` or quoted `filename="..."` from a Content-Disposition header. */
export function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\r\n]+)/i.exec(header)?.[1];
  if (star) {
    try {
      const decoded = decodeURIComponent(star.trim());
      if (decoded) return decoded;
    } catch {
      // fall through to quoted filename
    }
  }
  const quoted = /filename\s*=\s*"([^"]+)"/i.exec(header)?.[1];
  if (quoted?.trim()) return quoted.trim();
  const bare = /filename\s*=\s*([^;\s]+)/i.exec(header)?.[1];
  return bare?.trim() || null;
}

/**
 * Determine the final downloaded filename.
 * When `preferredBase` is provided (e.g. a specific part's name like "Mirror Stem Arm"),
 * we keep the server's file extension while ensuring the file downloads under the part's name.
 */
export function resolveDownloadFilename(
  contentDisposition: string | null,
  format: ExportFileFormat,
  preferredBase?: string,
): string {
  const fromHeader = parseContentDispositionFilename(contentDisposition);
  const extFromHeader = fromHeader ? /\.([a-z0-9]+)$/i.exec(fromHeader)?.[1]?.toLowerCase() : null;
  const ext = extFromHeader ?? extForFormat(format);
  if (preferredBase?.trim()) {
    const stripped = preferredBase.trim().replace(new RegExp(`\\.${ext}$`, "i"), "");
    const clean = safeFileName(stripped, "part");
    return `${clean}.${ext}`;
  }
  if (fromHeader) return fromHeader;
  return `model.${ext}`;
}

/** Downloads the server's export of one tab or part (STEP, STL or flat-pattern DXF/SVG/JSON). */
export async function exportFile(
  docId: string,
  branch: string,
  tab: string,
  format: ExportFileFormat,
  extra?: { bodyId?: string; quality?: "print" | "fine"; fileName?: string },
): Promise<void> {
  const r = await fetch(`/api/documents/${docId}/branches/${encodeURIComponent(branch)}/export`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tab_id: tab,
      format,
      body_id: extra?.bodyId,
      quality: extra?.quality,
      filename: extra?.fileName,
    }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, j?.error?.message ?? r.statusText);
  }
  const name = resolveDownloadFilename(r.headers.get("content-disposition"), format, extra?.fileName);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await r.blob());
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
