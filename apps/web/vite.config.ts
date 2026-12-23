import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build, defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const cloudDir = resolve(import.meta.dirname, "../../cloud/web");
const cloudEntry = resolve(cloudDir, "register.ts");
const useCloud = process.env.THRIVIMA_CLOUD === "1" && existsSync(cloudEntry);
const webOrigin = resolve(import.meta.dirname, "src/main.tsx");

/** Resolve bare dependencies imported by `cloud/web/` through `apps/web/node_modules`. */
const resolveCloudDeps: Plugin = {
  name: "thrivima-cloud-deps",
  resolveId(source, importer) {
    if (!importer || !importer.startsWith(cloudDir)) return null;
    if (source.startsWith(".") || source.startsWith("/") || source.startsWith("\0")) return null;
    if (source === "@cloud" || source.startsWith("@web/")) return null;
    return this.resolve(source, webOrigin, { skipSelf: true });
  },
};

/**
 * `virtual:first-step`: the first question of an everyday request, worked out with the Assistant's own code while
 * building (src/ai/agent/firstStep.ts). It cannot fall behind the code: this build ships both. Null in development,
 * where nothing is asked ahead; and where it does not work out, which costs a slow phone some seconds and no more.
 */
const FIRST = "virtual:first-step";
let building = false;
async function workOutFirstStep(): Promise<unknown> {
  const made = await build({
    root: import.meta.dirname,
    configFile: false,
    logLevel: "error",
    resolve: { alias },
    build: { write: false, minify: false, ssr: resolve(import.meta.dirname, "src/ai/agent/firstStep.build.ts"), rollupOptions: { output: { codeSplitting: false } } },
    ssr: { noExternal: true },
  });
  const [code] = ([made].flat()[0] as { output: { code?: string }[] }).output;
  const dir = mkdtempSync(join(tmpdir(), "thrivima-first-step-"));
  try {
    const file = join(dir, "firstStep.mjs");
    writeFileSync(file, code.code ?? "");
    // In a process of its own: it loads the kernel, and this config may itself be run in a way that cannot import a file.
    const ask = `const { readFileSync } = await import("node:fs"); const m = await import(${JSON.stringify(pathToFileURL(file).href)}); process.stdout.write(JSON.stringify(await m.workOutFirstStep(readFileSync(${JSON.stringify(resolve(import.meta.dirname, "../../packages/wasm/pkg/gc_wasm_bg.wasm"))}))));`;
    return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", ask], { encoding: "utf8", maxBuffer: 1 << 26 }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const firstStep: Plugin = {
  name: "thrivima-first-step",
  configResolved: (c) => void (building = c.command === "build"),
  resolveId: (id) => (id === FIRST ? `\0${FIRST}` : null),
  load: {
    filter: { id: /virtual:first-step$/ },
    async handler() {
      let first: unknown = null;
      try {
        if (building) first = await workOutFirstStep();
      } catch (e) {
        this.warn(`The first step is not asked ahead in this build: ${e instanceof Error ? e.message : String(e)}`);
      }
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(first))});`;
    },
  },
};

/**
 * The files of the design's screen, in the order they can be run in (what a file needs comes before it), written into
 * the page. The home fetches them while the person is still typing and runs them one by one (shell/phone/warm.ts):
 * import() alone would run them all in one go, and hold the page up for it. They stand in index.html because it is
 * never cached: file names in a cached file would outlive the files.
 */
const WARM = { ask: "src/ai/agent/early.ts", stage: "src/shell/phone/MakingStage.tsx", page: "src/shell/local/LocalDocumentPage.tsx", server: "src/shell/server/ServerDocument.tsx", chat: "src/ai/agent/AgentPanel.tsx" };
const warmList: Plugin = {
  name: "thrivima-warm-list",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(html, { bundle }) {
      const chunks = Object.values(bundle ?? {}).filter((c) => c.type === "chunk");
      const byFile = new Map(chunks.map((c) => [c.fileName, c]));
      const walk = (file: string, known: Set<string>, into: string[], css: Set<string>) => {
        const c = byFile.get(file);
        if (!c || known.has(file)) return;
        known.add(file);
        for (const i of c.imports) walk(i, known, into, css);
        for (const s of (c as { viteMetadata?: { importedCss: Set<string> } }).viteMetadata?.importedCss ?? []) css.add(s);
        into.push(file);
      };
      // What the page has already, and what every design needs first, is not listed again.
      const first = new Set<string>();
      for (const c of chunks) if (c.isEntry) walk(c.fileName, first, [], new Set());
      const list: Record<string, { js: string[]; css: string[] }> = {};
      for (const [name, module] of Object.entries(WARM)) {
        const at = resolve(import.meta.dirname, module).replace(/\\/g, "/");
        const root = chunks.find((c) => c.facadeModuleId?.replace(/\\/g, "/") === at);
        const js: string[] = [];
        const css = new Set<string>();
        if (root) walk(root.fileName, name === "ask" || name === "stage" ? first : new Set(first), js, css);
        list[name] = { js, css: [...css] };
      }
      return html.replace("</body>", `  <script type="application/json" id="warm-files">${JSON.stringify(list)}</script>\n  </body>`);
    },
  },
};

const alias = {
  "@cloud": useCloud ? cloudEntry : resolve(import.meta.dirname, "src/cloud/noop.ts"),
  "@web": resolve(import.meta.dirname, "src"),
};

export default defineConfig({
  plugins: [...(useCloud ? [resolveCloudDeps] : []), firstStep, warmList, react()],
  resolve: { alias },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["manifold-3d", "@graphicad/wasm", "@mujoco/mujoco"] },
  server: {
    fs: { allow: ["../.."] },
    // Dev: forward API and WebSocket traffic to gc-server (cargo run -p gc-server).
    proxy: {
      "/api": { target: process.env.GC_SERVER ?? "http://127.0.0.1:8080", ws: true, changeOrigin: false },
      ...(useCloud ? { "/scim": { target: process.env.GC_SERVER ?? "http://127.0.0.1:8080", changeOrigin: false } } : {}),
    },
  },
  // The manifest maps every chunk to its static imports, CSS and assets; tools/check-bundle.mjs
  // walks it to measure each route's real first load.
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1500,
    manifest: true,
    rolldownOptions: {
      output: {
        // What the first page needs is two files, not eighty: they compress better together, and React's half stays the
        // same from one release to the next. An icon two lazy pages share got a file of its own, or tied one page's
        // file to the other's: they are one small file.
        codeSplitting: {
          groups: [
            { name: "react", tags: ["$initial"], test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 4 },
            { name: "home", tags: ["$initial"], priority: 3 },
            { name: "icons", test: /lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/]/, priority: 2 },
          ],
        },
      },
    },
  },
});
