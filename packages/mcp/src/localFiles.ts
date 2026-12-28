/**
 * Files on the machine this MCP server runs on. Over stdio that is the
 * user's own machine, so tools read CAD files and write exports there. The
 * hosted endpoint (`--http`, behind gc-server's /api/mcp) runs on the
 * GraphiCAD server for many users: a path there would reach the server's
 * disk, so every tool that names a path is refused with a way forward
 * instead.
 */
import { isAbsolute, resolve } from "node:path";

let enabled = true;

export const REMOTE_FILES_HINT =
  "The hosted Thrivima MCP endpoint cannot read or write files on your computer. Give a public link to import_url (STEP, IGES, STL, DXF), or upload files in the app (or attach them to the AI chat) and use import_attachment; export from the app's Export menu; or run graphicad-mcp locally (npx graphicad-mcp) for tools that take a path.";

/** Turn local file access off for this process (the hosted endpoint). */
export function disableLocalFiles(): void {
  enabled = false;
}

export function localFilesEnabled(): boolean {
  return enabled;
}

/** Absolute path for `path` (relative to the working directory), or an error when local files are off. */
export function localPath(path: string): string {
  if (!enabled) throw new Error(REMOTE_FILES_HINT);
  return isAbsolute(path) ? path : resolve(process.cwd(), path);
}

// In-memory files: an attachment already on the server handed to a tool that
// takes a path (import_attachment → import_file), without touching the disk.
const memory = new Map<string, { name: string; bytes: Uint8Array }>();
const PREFIX = "gc-memory://";

export function memoryFile(name: string, bytes: Uint8Array): { path: string; release: () => void } {
  const path = `${PREFIX}${crypto.randomUUID()}/${name}`;
  memory.set(path, { name, bytes });
  return { path, release: () => memory.delete(path) };
}

/** The bytes of an in-memory file, or undefined for a real path. */
export function readMemoryFile(path: string): { name: string; bytes: Uint8Array } | undefined {
  return path.startsWith(PREFIX) ? memory.get(path) : undefined;
}
