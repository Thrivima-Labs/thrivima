/**
 * Unit-test support; app code never imports this. Vitest stubs CSS imports
 * (even `?raw`), so tests read the token stylesheets from disk, through
 * Node's built-in fs (the app's typecheck has no Node types).
 */
import { setTokenBlocks, tokenBlocksFromCss, type TokenBlocks } from "./theme";

interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}

const nodeFs = () => (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");

/** The stylesheets that define colour tokens, in cascade order. */
export const TOKEN_FILES = ["../styles/tokens.css", "../styles/viewport-tokens.css"] as const;

export const readTokenCss = (): string[] => TOKEN_FILES.map((f) => nodeFs().readFileSync(new URL(f, import.meta.url), "utf8"));

export const fileTokenBlocks = (): TokenBlocks => tokenBlocksFromCss(...readTokenCss());

/** Palettes read the real token files from now on. */
export function useFileTokens(): void {
  setTokenBlocks(fileTokenBlocks());
}
