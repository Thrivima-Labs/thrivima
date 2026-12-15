#!/usr/bin/env node
/**
 * One-command Desktop Packaging Pipeline for Linux, Windows, and macOS.
 *
 * Usage:
 *   node scripts/package.mjs                 # builds native installer(s) for current OS
 *   node scripts/package.mjs --dir           # builds unpacked app bundle only (fast verification)
 *   node scripts/package.mjs --target deb    # builds specific electron-builder target
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(scriptsDir, "..");
const repoRoot = join(desktopDir, "..");
const webIndex = join(repoRoot, "apps", "web", "dist", "index.html");

const args = process.argv.slice(2);
const dirOnly = args.includes("--dir");
const skipTests = args.includes("--skip-tests");
const targetIdx = args.indexOf("--target");
const explicitTarget = targetIdx >= 0 ? args[targetIdx + 1] : null;

function run(cmd, cmdArgs, cwd = desktopDir, extraEnv = {}) {
  console.log(`\n[thrivima-desktop] > ${cmd} ${cmdArgs.join(" ")}`);
  execFileSync(cmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...extraEnv },
  });
}

// 1. Ensure web frontend dist exists (does not rebuild if already present unless --rebuild-web is passed).
if (!existsSync(webIndex) || args.includes("--rebuild-web")) {
  console.log("[thrivima-desktop] Web dist missing or --rebuild-web requested; building web assets...");
  run(process.execPath, [join(repoRoot, "tools", "build-wasm.mjs")], repoRoot);
  run("pnpm", ["--filter", "@graphicad/web", "build"], repoRoot);
}

// 2. Compile local `gc-server` sidecar binary.
run(process.execPath, [join(scriptsDir, "build-server.mjs")]);

// 3. Bundle & relink platform OCCT shared libraries + LGPL-2.1 notices.
run(process.execPath, [join(scriptsDir, "bundle-native.mjs")]);

// 4. Smoke-test the bundled local sidecar + gateway + bidirectional sync before packaging.
if (!skipTests) {
  run(process.execPath, ["--test", join(desktopDir, "test", "sync.test.mjs")]);
}

// 5. Run electron-builder to produce distributable installer(s).
const ebBin = join(
  desktopDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-builder.cmd" : "electron-builder",
);

const ebArgs = ["--config", "electron-builder.json", "--publish", "never"];
if (dirOnly) {
  ebArgs.push("--dir");
} else if (explicitTarget) {
  if (process.platform === "linux") ebArgs.push("--linux", explicitTarget);
  else if (process.platform === "win32") ebArgs.push("--win", explicitTarget);
  else if (process.platform === "darwin") ebArgs.push("--mac", explicitTarget);
}

// Allow unsigned CI/local macOS builds when no Apple Developer ID certificate is loaded.
const extraEnv = {};
if (process.platform === "darwin" && !process.env.CSC_LINK && !process.env.CSC_NAME) {
  extraEnv.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}

run(ebBin, ebArgs, desktopDir, extraEnv);
console.log(`\n[thrivima-desktop] Packaging complete! Output artifacts are in ${join(desktopDir, "dist")}`);
