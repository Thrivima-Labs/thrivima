// Build the publishable @graphicad/mcp into packages/mcp/dist:
//   graphicad-mcp.mjs   one ESM bundle: this package, @graphicad/ai-core, the
//                       gc_wasm JS bindings and the web app modules it uses
//   wasm/*.wasm         the GraphiCAD WASM modules it loads (from `node tools/build-wasm.mjs`) and their build-info.json
//   package.json        the published manifest: real npm dependencies only
//   README.md, LICENSE (Apache-2.0), NOTICE, THIRD_PARTY_NOTICES.md
// Then `npm pack ./dist` (or `npm publish ./dist`); see docs/mcp.md.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { allowStaleFromEnv, enforce, inspect, STAMP_FILE } from "../src/wasmStamp.ts";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");
const root = join(pkgDir, "../..");
const dist = join(pkgDir, "dist");
const wasmPkg = join(root, "packages/wasm/pkg");
const WASM = ["gc_wasm_bg.wasm", "gc_wasm_drawing_bg.wasm", "gc_wasm_cam_bg.wasm"];

const src = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
// Bundled npm packages: manifold-3d's own dependencies are its CLI's (esbuild, sharp, glTF tools, ~70 MB) and the
// server needs only its WASM core, so the core goes in the bundle and its .wasm next to it.
const BUNDLED_NPM = ["manifold-3d"];
// Real npm packages stay dependencies; the workspace ones are bundled.
const external = Object.entries(src.dependencies ?? {})
  .filter(([k, v]) => !String(v).startsWith("workspace:") && !BUNDLED_NPM.includes(k))
  .map(([k]) => k);

const VERSION = /VERSION = "([^"]+)"/.exec(readFileSync(join(pkgDir, "src/version.ts"), "utf8"))?.[1];
if (VERSION !== src.version) {
  console.error(`src/version.ts says ${VERSION}, package.json ${src.version}: make them equal.`);
  process.exit(1);
}

for (const f of WASM) {
  if (!existsSync(join(wasmPkg, f))) {
    console.error(`packages/wasm/pkg/${f} is missing: run \`node tools/build-wasm.mjs\` in the repository first.`);
    process.exit(1);
  }
}
// A published package with an old feature catalogue is the stale-build trap at scale: refuse it here too.
try {
  enforce(inspect(join(wasmPkg, "gc_wasm_bg.wasm")), { allowStale: allowStaleFromEnv(), warn: (m) => console.warn(m) });
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "wasm"), { recursive: true });

// The app's icon module draws React glyphs; the modules bundled here import it only for UI, so it becomes
// empty stand-ins with the same export names (as src/resolve-hook.mjs does when running from source).
const GLYPHS = /[\\/]apps[\\/]web[\\/]src[\\/]tabs[\\/]icons[\\/]index\.ts$/;
const stubGlyphs = {
  name: "graphicad-stub-glyphs",
  load(id) {
    if (!GLYPHS.test(id)) return null;
    const text = readFileSync(id, "utf8");
    const names = [...text.matchAll(/^export const ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
    return { code: names.map((n) => `export const ${n} = null;`).join("\n"), moduleSideEffects: false };
  },
};

// Vite asset URLs (`…wasm?url`) appear in app modules on browser-only paths the MCP server never runs.
const noAssetUrls = {
  name: "graphicad-no-asset-urls",
  resolveId(id) {
    return /\?url$/.test(id) ? `\0asset-url:${id}` : null;
  },
  load(id) {
    return id.startsWith("\0asset-url:") ? 'export default "";' : null;
  },
};

const bundle = await rolldown({
  input: join(here, "entry.mjs"),
  platform: "node",
  external: (id) => id.startsWith("node:") || external.some((e) => id === e || id.startsWith(`${e}/`)),
  plugins: [stubGlyphs, noAssetUrls],
  transform: { define: { __GC_BUNDLED__: "true" } },
  checks: { eval: false },
  logLevel: "warn",
});
const { output } = await bundle.write({
  file: join(dist, "graphicad-mcp.mjs"),
  format: "esm",
  codeSplitting: false,
  banner: "#!/usr/bin/env node\n// @graphicad/mcp: GraphiCAD's MCP server, bundled. Source: https://github.com/Thrivima-Labs/thrivima/tree/main/packages/mcp",
  minify: false,
});
await bundle.close();

// Which npm packages went into the bundle, for the notices file.
const bundled = new Set();
for (const chunk of output) {
  if (chunk.type !== "chunk") continue;
  for (const id of Object.keys(chunk.modules)) {
    const m = /node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id);
    if (m) bundled.add(m[1].split(sep).join("/"));
    if (id.includes(`${sep}apps${sep}web${sep}`) || id.includes("/apps/web/")) bundled.add("@graphicad/web (modules)");
  }
}

for (const f of WASM) copyFileSync(join(wasmPkg, f), join(dist, "wasm", f));
// The stamp travels with the .wasm: the published server still checks the file is the one it describes.
if (existsSync(join(wasmPkg, STAMP_FILE))) copyFileSync(join(wasmPkg, STAMP_FILE), join(dist, "wasm", STAMP_FILE));
// manifold.js loads `new URL("manifold.wasm", import.meta.url)`: beside the bundle.
copyFileSync(join(pkgDir, "node_modules/manifold-3d/manifold.wasm"), join(dist, "manifold.wasm"));
copyFileSync(join(pkgDir, "README.md"), join(dist, "README.md"));
copyFileSync(join(pkgDir, "LICENSE"), join(dist, "LICENSE"));
copyFileSync(join(pkgDir, "NOTICE"), join(dist, "NOTICE"));

// Licence texts of bundled third-party packages (their licences ask for the notice to travel with the code).
const notices = ["# Third-party notices", "", "graphicad-mcp.mjs bundles the following npm packages. Their licences follow.", ""];
const resolveFrom = [join(root, "apps/web/node_modules"), join(root, "packages/ai-core/node_modules"), join(pkgDir, "node_modules"), join(root, "node_modules")];
for (const name of [...bundled].sort()) {
  if (name.startsWith("@graphicad/")) continue;
  const dir = resolveFrom.map((d) => join(d, name)).find((d) => existsSync(join(d, "package.json")));
  if (!dir) continue;
  const meta = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const lic = readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f));
  notices.push(`## ${name} ${meta.version} (${meta.license ?? "see below"})`, "", lic ? readFileSync(join(dir, lic), "utf8").trim() : "(no licence file shipped)", "");
}
writeFileSync(join(dist, "THIRD_PARTY_NOTICES.md"), `${notices.join("\n")}\n`);

// The published manifest: no workspace refs, no dev tooling, the bundle as the bin.
const manifest = {
  name: src.name,
  version: src.version,
  description: src.description,
  keywords: src.keywords,
  homepage: src.homepage,
  bugs: src.bugs,
  repository: src.repository,
  license: src.license,
  type: "module",
  bin: { "graphicad-mcp": "graphicad-mcp.mjs" },
  files: ["graphicad-mcp.mjs", "manifold.wasm", "wasm/", "README.md", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"],
  engines: src.publishEngines ?? src.engines,
  dependencies: Object.fromEntries(external.map((k) => [k, src.dependencies[k]])),
  publishConfig: { access: src.publishConfig?.access ?? "public" },
};
const text = JSON.stringify(manifest, null, 2);
if (text.includes("workspace:")) throw new Error("dist/package.json still has a workspace: reference");
writeFileSync(join(dist, "package.json"), `${text}\n`);

const kib = (p) => `${(statSync(p).size / 1024).toFixed(0)} KiB`;
for (const f of ["graphicad-mcp.mjs", "manifold.wasm", ...WASM.map((w) => `wasm/${w}`)]) console.log(`${f.padEnd(32)} ${kib(join(dist, f))}`);
console.log(`bundled packages: ${[...bundled].sort().join(", ") || "(none)"}`);
console.log(`built ${relative(process.cwd(), dist) || "."}: npm pack ./dist`);
