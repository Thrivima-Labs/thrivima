#!/usr/bin/env node
/**
 * Bundles dynamically-linked OpenCASCADE (OCCT) shared libraries alongside
 * `desktop/bin/gc-server` for standalone redistribution across all 3 platforms:
 *
 *  - Linux   (`desktop/bin/lib/libTK*.so*` + transitive non-ABI libs + `$ORIGIN/lib` RPATH)
 *  - macOS   (`desktop/bin/lib/libTK*.dylib` + `@rpath` / `@loader_path` + `codesign -s -`)
 *  - Windows (`desktop/bin/TK*.dll` + runtime DLLs beside `gc-server.exe`)
 *  - Licenses (`desktop/bin/licenses/` — LGPL-2.1 + OCCT Exception compliance notice)
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(scriptsDir, "..");
const binDir = join(desktopDir, "bin");
const libDir = join(binDir, "lib");
const licenseDir = join(binDir, "licenses");
const binName = process.platform === "win32" ? "gc-server.exe" : "gc-server";
const serverBin = join(binDir, binName);

if (!existsSync(serverBin)) {
  execFileSync(process.execPath, [join(scriptsDir, "build-server.mjs")], { stdio: "inherit" });
}

function hasTool(cmd) {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// Base Linux glibc / X11 / GPU driver libraries that MUST come from the host OS
// (standard AppImage / Freedesktop excludelist so GPU drivers and NSS match the host).
const LINUX_HOST_ABI_LIBS = [
  /^linux-vdso\.so/,
  /^ld-linux/,
  /^libc\.so\./,
  /^libm\.so\./,
  /^libdl\.so\./,
  /^librt\.so\./,
  /^libpthread\.so\./,
  /^libresolv\.so\./,
  /^libutil\.so\./,
  /^libnsl\.so\./,
  /^libnss_/,
  /^libgcc_s\.so\./,
  /^libstdc\+\+\.so\./,
  /^libX11(-xcb)?\.so\./,
  /^libXext\.so\./,
  /^libXi\.so\./,
  /^libXau\.so\./,
  /^libXdmcp\.so\./,
  /^libXrender\.so\./,
  /^libXfixes\.so\./,
  /^libXcursor\.so\./,
  /^libXrandr\.so\./,
  /^libxcb(-.*)?\.so\./,
  /^libGL(X|ESv2|dispatch)?\.so\./,
  /^libEGL\.so\./,
  /^libOpenGL\.so\./,
  /^libdrm\.so\./,
  /^libgbm\.so\./,
  /^libwayland-.*\.so\./,
  /^libfontconfig\.so\./,
  /^libfreetype\.so\./,
  /^libexpat\.so\./,
  /^libz\.so\./,
  /^libuuid\.so\./,
];

function isLinuxHostAbi(soname) {
  return LINUX_HOST_ABI_LIBS.some((re) => re.test(soname));
}

function bundleLinux() {
  rmSync(libDir, { recursive: true, force: true });
  mkdirSync(libDir, { recursive: true });

  const extraSearch = [join(homedir(), ".local/opt/occt-7.9.3/lib"), "/opt/occt/lib"].filter((d) => existsSync(d));
  const env = { ...process.env };
  if (extraSearch.length) {
    env.LD_LIBRARY_PATH = [...extraSearch, env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  }

  const out = execFileSync("ldd", [serverBin], { encoding: "utf8", env });
  const bundled = [];

  for (const line of out.split("\n")) {
    const m = /^\s*(\S+)\s*=>\s*(\/\S+)\s+\(0x/.exec(line);
    if (!m) continue;
    const [, soname, resolvedPath] = m;
    if (isLinuxHostAbi(soname)) continue;
    if (!existsSync(resolvedPath)) continue;

    const real = realpathSync(resolvedPath);
    const dest = join(libDir, soname);
    copyFileSync(real, dest);
    chmodSync(dest, 0o755);
    bundled.push(soname);
  }

  const usePatchelf = hasTool("patchelf");
  if (usePatchelf) {
    execFileSync("patchelf", ["--set-rpath", "$ORIGIN/lib", serverBin]);
    for (const soname of bundled) {
      try {
        execFileSync("patchelf", ["--set-rpath", "$ORIGIN", join(libDir, soname)]);
      } catch {
        // Ignore read-only or non-dynamic sections.
      }
    }
  }

  try {
    execFileSync("strip", ["--strip-unneeded", serverBin], { stdio: "ignore" });
  } catch {
    // Already stripped or strip unavailable.
  }

  console.log(
    `[thrivima-desktop] Bundled ${bundled.length} Linux shared libraries into ${libDir} (patchelf=${usePatchelf})`,
  );
}

function parseOtoolDeps(machPath) {
  const out = execFileSync("otool", ["-L", machPath], { encoding: "utf8" });
  const lines = out.split("\n").slice(1);
  const deps = [];
  for (const l of lines) {
    const m = /^\s+(\S+)\s+\(compatibility version/.exec(l);
    if (m) deps.push(m[1]);
  }
  return deps;
}

function resolveMacDylib(dep, searchDirs) {
  if (dep.startsWith("/System/") || dep.startsWith("/usr/lib/")) return null;
  if (dep.startsWith("/") && existsSync(dep)) return dep;
  const name = basename(dep);
  for (const dir of searchDirs) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function bundleMacos() {
  rmSync(libDir, { recursive: true, force: true });
  mkdirSync(libDir, { recursive: true });

  const crossX64OnArm64 =
    process.arch === "arm64" && (process.env.CARGO_BUILD_TARGET || "").startsWith("x86_64-");
  const searchDirs = [
    process.env.OCCT_LIB_DIR,
    ...(crossX64OnArm64 ? [] : ["/opt/homebrew/lib"]),
    "/usr/local/lib",
    "/opt/occt/lib",
  ].filter((d) => d && existsSync(d));

  const queue = [serverBin];
  const seenMach = new Set();
  const copiedByName = new Map(); // basename -> destPath

  while (queue.length > 0) {
    const current = queue.shift();
    if (seenMach.has(current)) continue;
    seenMach.add(current);

    const isRootBin = current === serverBin;
    const deps = parseOtoolDeps(current);

    for (const dep of deps) {
      const resolved = resolveMacDylib(dep, searchDirs);
      if (!resolved) continue;
      const name = basename(resolved);
      if (current.endsWith(`/${name}`) && !isRootBin) continue;

      let dest = copiedByName.get(name);
      if (!dest) {
        dest = join(libDir, name);
        copyFileSync(realpathSync(resolved), dest);
        chmodSync(dest, 0o755);
        execFileSync("install_name_tool", ["-id", `@rpath/${name}`, dest]);
        copiedByName.set(name, dest);
        queue.push(dest);
      }

      execFileSync("install_name_tool", ["-change", dep, `@rpath/${name}`, current]);
    }
  }

  try {
    execFileSync("install_name_tool", ["-add_rpath", "@executable_path/lib", serverBin], { stdio: "ignore" });
  } catch {
    // RPATH already present from build-server.mjs RUSTFLAGS.
  }

  for (const dest of copiedByName.values()) {
    try {
      execFileSync("install_name_tool", ["-add_rpath", "@loader_path", dest], { stdio: "ignore" });
    } catch {
      // Already present.
    }
    execFileSync("codesign", ["--force", "--sign", "-", dest]);
  }
  execFileSync("codesign", ["--force", "--sign", "-", serverBin]);

  console.log(`[thrivima-desktop] Bundled & re-signed ${copiedByName.size} macOS dylibs into ${libDir}`);
}

function bundleWindows() {
  const vcpkgRoot = process.env.VCPKG_INSTALLATION_ROOT || process.env.VCPKG_ROOT || "C:\\vcpkg";
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") || "Path";
  const pathDirs = (process.env[pathKey] || "").split(";").filter(Boolean);

  const searchDirs = [
    process.env.OCCT_BIN_DIR,
    process.env.OCCT_LIB_DIR ? join(process.env.OCCT_LIB_DIR, "..", "bin") : null,
    join(vcpkgRoot, "installed", "x64-windows", "bin"),
    "C:\\occt\\win64\\vc14\\bin",
    ...pathDirs,
  ].filter((d) => d && existsSync(d));

  const occtDir = searchDirs.find((d) => existsSync(join(d, "TKernel.dll")));
  if (!occtDir) {
    throw new Error(
      `Could not locate TKernel.dll on Windows. Set OCCT_BIN_DIR to the folder containing OpenCASCADE's TK*.dll files.`,
    );
  }

  let count = 0;
  for (const file of readdirSync(occtDir)) {
    if (!/\.dll$/i.test(file)) continue;
    copyFileSync(join(occtDir, file), join(binDir, file));
    count++;
  }
  console.log(`[thrivima-desktop] Bundled ${count} Windows DLLs from ${occtDir} into ${binDir}`);
}

function bundleLicenses() {
  mkdirSync(licenseDir, { recursive: true });
  const candidates = [
    process.env.OCCT_LIB_DIR ? join(process.env.OCCT_LIB_DIR, "..", "share", "doc", "opencascade") : null,
    "/opt/occt/share/licenses",
    join(homedir(), ".local/opt/occt-7.9.3/share/licenses"),
    "/opt/homebrew/share/opencascade",
    "/usr/local/share/opencascade",
  ].filter(Boolean);

  let copied = 0;
  for (const dir of candidates) {
    for (const f of ["LICENSE_LGPL_21.txt", "OCCT_LGPL_EXCEPTION.txt"]) {
      const p = join(dir, f);
      if (existsSync(p)) {
        copyFileSync(p, join(licenseDir, f));
        copied++;
      }
    }
    if (copied > 0) break;
  }

  if (!copied && existsSync("/usr/share/doc/libocct-foundation-dev/copyright")) {
    copyFileSync("/usr/share/doc/libocct-foundation-dev/copyright", join(licenseDir, "OCCT_COPYRIGHT_DEBIAN.txt"));
  }
  const vcpkgRoot = process.env.VCPKG_INSTALLATION_ROOT || process.env.VCPKG_ROOT || "C:\\vcpkg";
  const vcpkgCopyright = join(vcpkgRoot, "installed", "x64-windows", "share", "opencascade", "copyright");
  if (!copied && existsSync(vcpkgCopyright)) {
    copyFileSync(vcpkgCopyright, join(licenseDir, "OCCT_COPYRIGHT_VCPKG.txt"));
  }

  writeFileSync(
    join(licenseDir, "THIRD_PARTY_NOTICES.txt"),
    [
      "Thrivima Desktop — Third-Party Dynamic Library Notice",
      "=====================================================",
      "",
      "Open CASCADE Technology (OCCT)",
      "Licence: GNU Lesser General Public License v2.1 (LGPL-2.1) with the Open CASCADE Exception.",
      "Source:  https://github.com/Open-Cascade-SAS/OCCT",
      "",
      "Compliance & Dynamic Relinking:",
      "Thrivima links Open CASCADE Technology strictly dynamically as unmodified shared libraries",
      "(libTK*.so on Linux, libTK*.dylib on macOS, TK*.dll on Windows) located in this application's",
      "resources/bin directory. Users may inspect or replace these shared libraries with compatible",
      "builds of Open CASCADE Technology under the terms of LGPL-2.1.",
      "On macOS, after replacing a .dylib inside Thrivima.app, re-sign the bundle locally with:",
      "  codesign --force --deep --sign - /Applications/Thrivima.app",
      "",
    ].join("\n"),
  );
}

if (process.platform === "linux") bundleLinux();
else if (process.platform === "darwin") bundleMacos();
else if (process.platform === "win32") bundleWindows();
else throw new Error(`Unsupported platform: ${process.platform}`);

bundleLicenses();
console.log(`[thrivima-desktop] Native bundle & LGPL notices ready in ${binDir}`);
