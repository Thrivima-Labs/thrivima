// Node resolve hook: "./engine" → "./engine.ts" for the TypeScript sources
// (this package's and @graphicad/ai-core's), which use bundler-style imports.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    // A directory (`@graphicad/ai-core/src/library`) is its index.ts, as bundlers resolve it.
    if (e?.code === "ERR_UNSUPPORTED_DIR_IMPORT") return next(`${specifier}/index.ts`, context);
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    // A package's source file by path (`@graphicad/ai-core/src/library/meta`), as the web app imports them.
    const subpath = /^@graphicad\/[^/]+\/src\//.test(specifier);
    if (!(relative || subpath) || /\.[cm]?[jt]s$/.test(specifier) || e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
    return next(`${specifier}.ts`, context);
  }
}

// The web app's glyph modules draw React icons; the app modules the agents reuse by path (urdf.ts via model.ts)
// import them only for UI, so in Node they load as empty stand-ins with the same export names.
const GLYPHS = /\/apps\/web\/src\/tabs\/icons\/index\.ts$/;
export async function load(url, context, next) {
  if (GLYPHS.test(url)) {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(new URL(url), "utf8");
    const names = [...text.matchAll(/^export const ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
    return { format: "module", source: names.map((n) => `export const ${n} = null;`).join("\n"), shortCircuit: true };
  }
  return next(url, context);
}
