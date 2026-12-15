/**
 * Where the GraphiCAD WASM modules are. In the repository they come from the
 * workspace package (packages/wasm/pkg, built by `node tools/build-wasm.mjs`); in the
 * published package the build copies them next to the bundle, in `wasm/`.
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/** Set to true by the bundler (scripts/build.mjs) for the published package. */
declare const __GC_BUNDLED__: boolean | undefined;

export function wasmFile(name: string): string {
  if (typeof __GC_BUNDLED__ !== "undefined" && __GC_BUNDLED__) return fileURLToPath(new URL(`./wasm/${name}`, import.meta.url));
  // @graphicad/wasm has no "exports" map, so its files resolve by path.
  return createRequire(import.meta.url).resolve(`@graphicad/wasm/pkg/${name}`);
}
