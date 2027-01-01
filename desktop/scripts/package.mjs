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
    env: signingSafeEnv({ ...process.env, ...extraEnv }),
  });
}

/**
 * CI passes unset secrets as empty strings (`CSC_LINK: ${{ secrets.CSC_LINK }}`). electron-builder
 * reads an empty CSC_LINK as a certificate path relative to the project, resolves it to the
 * desktop folder itself and stops with "⨯ .../desktop not a file" (the macOS release failure of
 * desktop-v0.1.4-rc.1). Drop empty signing variables so an unsigned build stays unsigned.
 */
export function signingSafeEnv(env) {
  const out = { ...env };
  for (const k of [
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
    "CSC_NAME",
    "WIN_CSC_LINK",
    "WIN_CSC_KEY_PASSWORD",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
  ]) {
    if (typeof out[k] === "string" && out[k].trim() === "") delete out[k];
  }
  return out;
}

// 1. Ensure web frontend dist exists (does not rebuild if already present unless --rebuild-web is passed).
if (!existsSync(webIndex) || args.includes("--rebuild-web")) {
  console.log("[thrivima-desktop] Web dist missing or --rebuild-web requested; building web assets...");
  run(process.execPath, [join(repoRoot, "tools", "build-wasm.mjs")], repoRoot);
  run("pnpm", ["--filter", "@graphicad/web", "build"], repoRoot);
}

// 2. Compile local `gc-server` sidecar binary and the isolated LGPL-2.1 `occt-shadow` (`occt-rs`) kernel sidecar.
run(process.execPath, [join(scriptsDir, "build-server.mjs")]);
run(process.execPath, [join(scriptsDir, "build-occt-shadow.mjs")]);

// 3. Bundle & relink platform OCCT shared libraries + LGPL-2.1 notices.
run(process.execPath, [join(scriptsDir, "bundle-native.mjs")]);

const targetArch = (process.env.THRIVIMA_DESKTOP_ARCH || "").trim();
const isCrossMacX64 = process.platform === "darwin" && process.arch === "arm64" && targetArch === "x64";

function canRunRosetta() {
  try {
    execFileSync("arch", ["-x86_64", "/usr/bin/true"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// 4. Smoke-test the bundled local sidecar + gateway + bidirectional sync before packaging.
if (!skipTests) {
  if (isCrossMacX64 && !canRunRosetta()) {
    console.log("[thrivima-desktop] Skipping sidecar runtime sync test on arm64 host without Rosetta 2 (x64 cross-build).");
  } else {
    run(process.execPath, ["--test", join(desktopDir, "test", "sync.test.mjs")]);
  }
}

// 5. Run electron-builder to produce distributable installer(s).
const ebBin = join(
  desktopDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-builder.cmd" : "electron-builder",
);

const ebArgs = ["--config", "electron-builder.json", "--publish", "never"];
if (targetArch === "x64") ebArgs.push("--x64");
else if (targetArch === "arm64") ebArgs.push("--arm64");
if (dirOnly) {
  ebArgs.push("--dir");
} else if (explicitTarget) {
  if (process.platform === "linux") ebArgs.push("--linux", explicitTarget);
  else if (process.platform === "win32") ebArgs.push("--win", explicitTarget);
  else if (process.platform === "darwin") ebArgs.push("--mac", explicitTarget);
}

// Allow unsigned CI/local macOS builds when no Apple Developer ID certificate is loaded.
const extraEnv = {};
const hasCert = Boolean(process.env.CSC_LINK?.trim() || process.env.CSC_NAME?.trim());
if (process.platform === "darwin" && !hasCert) {
  extraEnv.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}

run(ebBin, ebArgs, desktopDir, extraEnv);
console.log(`\n[thrivima-desktop] Packaging complete! Output artifacts are in ${join(desktopDir, "dist")}`);
