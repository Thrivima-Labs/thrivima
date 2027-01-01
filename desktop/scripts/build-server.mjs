#!/usr/bin/env node
/**
 * Cross-platform builder for the local `gc-server` sidecar binary (`desktop/bin/`).
 * Supports Linux (Ubuntu/Debian/Fedora/Arch), macOS (arm64 & x64), and Windows (x64 MSVC)
 * without modifying any web or Rust workspace files.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(desktopDir, "..");
const binName = process.platform === "win32" ? "gc-server.exe" : "gc-server";
const outBin = join(desktopDir, "bin", binName);

if (existsSync(outBin) && !process.argv.includes("--force")) {
  console.log(`[thrivima-desktop] Local sidecar binary ready: ${outBin}`);
  process.exit(0);
}

export function detectOcctPaths() {
  if (process.env.OCCT_INCLUDE_DIR && existsSync(join(process.env.OCCT_INCLUDE_DIR, "Standard_Version.hxx"))) {
    return {
      inc: process.env.OCCT_INCLUDE_DIR,
      lib: process.env.OCCT_LIB_DIR || null,
      bin: process.env.OCCT_BIN_DIR || (process.env.OCCT_LIB_DIR ? join(process.env.OCCT_LIB_DIR, "..", "bin") : null),
    };
  }

  const vcpkgRoot = process.env.VCPKG_INSTALLATION_ROOT || process.env.VCPKG_ROOT || "C:\\vcpkg";
  const candidates = [
    // Custom / Docker OCCT 7.9.3 builds
    { inc: join(homedir(), ".local/opt/occt-7.9.3/include/opencascade"), lib: join(homedir(), ".local/opt/occt-7.9.3/lib") },
    { inc: "/opt/occt/include/opencascade", lib: "/opt/occt/lib" },
    // Debian / Ubuntu (x86_64 & arm64) and Fedora / Arch
    { inc: "/usr/include/opencascade", lib: "/usr/lib/x86_64-linux-gnu" },
    { inc: "/usr/include/opencascade", lib: "/usr/lib/aarch64-linux-gnu" },
    { inc: "/usr/include/opencascade", lib: "/usr/lib64" },
    { inc: "/usr/include/opencascade", lib: "/usr/lib" },
    // macOS Homebrew (Apple Silicon & Intel)
    { inc: "/opt/homebrew/include/opencascade", lib: "/opt/homebrew/lib" },
    { inc: "/usr/local/include/opencascade", lib: "/usr/local/lib" },
    // Windows vcpkg & official OCCT install layouts
    {
      inc: join(vcpkgRoot, "installed", "x64-windows", "include", "opencascade"),
      lib: join(vcpkgRoot, "installed", "x64-windows", "lib"),
      bin: join(vcpkgRoot, "installed", "x64-windows", "bin"),
    },
    { inc: "C:\\occt\\inc", lib: "C:\\occt\\win64\\vc14\\lib", bin: "C:\\occt\\win64\\vc14\\bin" },
  ];

  for (const c of candidates) {
    if (existsSync(join(c.inc, "Standard_Version.hxx"))) {
      return {
        inc: c.inc,
        lib: c.lib && existsSync(c.lib) ? c.lib : null,
        bin: c.bin && existsSync(c.bin) ? c.bin : null,
      };
    }
  }
  return { inc: null, lib: null, bin: null };
}

function resolveTargetDir() {
  if (process.env.CARGO_TARGET_DIR) return process.env.CARGO_TARGET_DIR;
  const repoTarget = join(repoRoot, "target");
  try {
    const st = lstatSync(repoTarget);
    if (st.isSymbolicLink() && !existsSync(repoTarget)) {
      return join(tmpdir(), "graphicad-desktop-target");
    }
    if (existsSync(repoTarget)) return repoTarget;
  } catch {
    // Fall back to tmpdir when repo target does not exist or disk is tight.
  }
  return join(tmpdir(), "graphicad-desktop-target");
}

const env = { ...process.env };
const occt = detectOcctPaths();
if (occt.inc) env.OCCT_INCLUDE_DIR = occt.inc;
if (occt.lib) env.OCCT_LIB_DIR = occt.lib;

// Platform linker & C++ portability flags (applied at build time without touching crates/gc-occt):
if (process.platform === "linux") {
  const rpathFlag = "-C link-arg=-Wl,-rpath,$ORIGIN/lib";
  if (!(env.RUSTFLAGS || "").includes("$ORIGIN/lib")) {
    env.RUSTFLAGS = [env.RUSTFLAGS, rpathFlag].filter(Boolean).join(" ");
  }
} else if (process.platform === "darwin") {
  const rpathFlag = "-C link-arg=-Wl,-rpath,@executable_path/lib";
  if (!(env.RUSTFLAGS || "").includes("@executable_path/lib")) {
    env.RUSTFLAGS = [env.RUSTFLAGS, rpathFlag].filter(Boolean).join(" ");
  }
} else if (process.platform === "win32") {
  // Ensure MSVC cl.exe defines M_PI and suppresses min/max macros when compiling gc-occt/cpp/*.cpp.
  const msvcFlags = "/D_USE_MATH_DEFINES /DNOMINMAX";
  if (!(env.CXXFLAGS || "").includes("_USE_MATH_DEFINES")) {
    env.CXXFLAGS = [env.CXXFLAGS, msvcFlags].filter(Boolean).join(" ");
  }
}

const targetDir = resolveTargetDir();
env.CARGO_TARGET_DIR = targetDir;
env.CARGO_PROFILE_RELEASE_LTO ??= "off";

const buildTarget = (env.CARGO_BUILD_TARGET || "").trim();
if (!buildTarget) delete env.CARGO_BUILD_TARGET;
const builtPath = buildTarget
  ? join(targetDir, buildTarget, "release", binName)
  : join(targetDir, "release", binName);
if (!existsSync(builtPath) || process.argv.includes("--force")) {
  const cargoArgs = ["build", "--release", "-p", "gc-server"];
  if (buildTarget) cargoArgs.push("--target", buildTarget);
  console.log(
    `[thrivima-desktop] Building gc-server (${process.platform}/${process.arch}${buildTarget ? ` -> ${buildTarget}` : ""}, target: ${targetDir})...`,
  );
  execFileSync("cargo", cargoArgs, {
    cwd: repoRoot,
    stdio: "inherit",
    env,
  });
}

mkdirSync(dirname(outBin), { recursive: true });
const tmpBin = `${outBin}.tmp.${process.pid}`;
copyFileSync(builtPath, tmpBin);
if (process.platform !== "win32") chmodSync(tmpBin, 0o755);
renameSync(tmpBin, outBin);
console.log(`[thrivima-desktop] Installed sidecar binary to ${outBin}`);
