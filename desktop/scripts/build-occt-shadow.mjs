#!/usr/bin/env node
/**
 * Builds the isolated LGPL-2.1 pure-Rust `occt-shadow` geometry kernel sidecar
 * (`Thrivima-Labs/OCCT-Rust`) into `desktop/bin/occt-shadow[.exe]`, alongside
 * its LGPL-2.1 license notices (`desktop/bin/licenses/occt-rs/`).
 *
 * LGPL-2.1 Compliance: `occt-shadow` is compiled and shipped as a standalone
 * executable that communicates with `gc-server` strictly over localhost HTTP.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(desktopDir, "..");
const binName = process.platform === "win32" ? "occt-shadow.exe" : "occt-shadow";
const outBin = join(desktopDir, "bin", binName);
const licenseDir = join(desktopDir, "bin", "licenses", "occt-rs");

const force = process.argv.includes("--force");
const allowMissing = process.argv.includes("--allow-missing");
const defaultRepoUrl = process.env.THRIVIMA_OCCT_RS_REPO || "https://github.com/Thrivima-Labs/OCCT-Rust.git";

if (existsSync(outBin) && !force) {
  console.log(`[thrivima-desktop] Local occt-shadow sidecar ready: ${outBin}`);
  process.exit(0);
}

function isOcctRsRoot(dir) {
  return Boolean(dir) && existsSync(join(dir, "crates", "occt-shadow", "Cargo.toml"));
}

function findOrCloneOcctRs() {
  const candidates = [
    process.env.THRIVIMA_OCCT_RS_DIR,
    join(repoRoot, "_occt-rs"),
    join(repoRoot, "..", "OCCT-Rust"),
    join(repoRoot, "..", "occt-rs-public"),
    join(repoRoot, "..", "occt-rs"),
  ].filter(Boolean);

  for (const c of candidates) {
    const abs = resolve(c);
    if (isOcctRsRoot(abs)) return abs;
  }

  const cloneDir = join(tmpdir(), "thrivima-occt-rs-src");
  if (isOcctRsRoot(cloneDir)) return cloneDir;

  if (allowMissing) return null;

  console.log(`[thrivima-desktop] Cloning OCCT-Rust (${defaultRepoUrl}) into ${cloneDir}...`);
  execFileSync("git", ["clone", "--depth", "1", defaultRepoUrl, cloneDir], {
    stdio: "inherit",
  });
  if (!isOcctRsRoot(cloneDir)) {
    throw new Error(`Cloned repository at ${cloneDir} does not contain crates/occt-shadow/Cargo.toml`);
  }
  return cloneDir;
}

const occtRsDir = findOrCloneOcctRs();
if (!occtRsDir) {
  console.warn("[thrivima-desktop] OCCT-Rust source not found (--allow-missing); skipping occt-shadow build.");
  process.exit(0);
}

const env = { ...process.env };
const targetDir = process.env.OCCT_RS_CARGO_TARGET_DIR || process.env.CARGO_TARGET_DIR || join(tmpdir(), "occt-rs-desktop-target");
env.CARGO_TARGET_DIR = targetDir;
env.CARGO_PROFILE_RELEASE_LTO ??= "off";
env.CARGO_PROFILE_RELEASE_DEBUG ??= "0";
env.CARGO_PROFILE_RELEASE_STRIP ??= "symbols";

const buildTarget = (env.CARGO_BUILD_TARGET || "").trim();
if (!buildTarget) delete env.CARGO_BUILD_TARGET;

const builtPath = buildTarget
  ? join(targetDir, buildTarget, "release", binName)
  : join(targetDir, "release", binName);

if (!existsSync(builtPath) || force) {
  const cargoArgs = ["build", "--release", "-p", "occt-shadow", "--bin", "occt-shadow"];
  if (buildTarget) cargoArgs.push("--target", buildTarget);
  console.log(
    `[thrivima-desktop] Building occt-shadow (${process.platform}/${process.arch}${buildTarget ? ` -> ${buildTarget}` : ""}, source: ${occtRsDir}, target: ${targetDir})...`,
  );
  execFileSync("cargo", cargoArgs, {
    cwd: occtRsDir,
    stdio: "inherit",
    env,
  });
}

mkdirSync(dirname(outBin), { recursive: true });
const tmpBin = `${outBin}.tmp.${process.pid}`;
copyFileSync(builtPath, tmpBin);
if (process.platform !== "win32") chmodSync(tmpBin, 0o755);
renameSync(tmpBin, outBin);

if (process.platform === "darwin") {
  try {
    execFileSync("codesign", ["--force", "--sign", "-", outBin], { stdio: "inherit" });
  } catch (e) {
    console.warn(`[thrivima-desktop] Warning: ad-hoc codesign of occt-shadow failed: ${e?.message || e}`);
  }
}

mkdirSync(licenseDir, { recursive: true });
for (const doc of ["LICENSE-LGPL-2.1.txt", "OCCT_LGPL_EXCEPTION.txt", "NOTICE"]) {
  const src = join(occtRsDir, doc);
  if (existsSync(src)) copyFileSync(src, join(licenseDir, doc));
}

console.log(`[thrivima-desktop] Installed occt-shadow sidecar to ${outBin}`);
