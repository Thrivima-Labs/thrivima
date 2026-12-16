import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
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

export default defineConfig({
  plugins: [...(useCloud ? [resolveCloudDeps] : []), react()],
  resolve: {
    alias: {
      "@cloud": useCloud ? cloudEntry : resolve(import.meta.dirname, "src/cloud/noop.ts"),
      "@web": resolve(import.meta.dirname, "src"),
    },
  },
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
  build: { target: "es2022", chunkSizeWarningLimit: 1500, manifest: true },
});
