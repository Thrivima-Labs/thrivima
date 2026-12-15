import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests are pure TypeScript and run in Node: no browser, no jsdom, and
// none of the app's Vite plugins or dev proxy.
export default defineConfig({
  resolve: {
    alias: {
      "@cloud": resolve(import.meta.dirname, "src/cloud/noop.ts"),
      "@web": resolve(import.meta.dirname, "src"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
