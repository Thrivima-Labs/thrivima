#!/usr/bin/env node
/**
 * Linux ABI baseline guard for the desktop sidecar.
 *
 * The AppImage and .deb deliberately take glibc and libstdc++ from the host (bundle-native.mjs
 * leaves libc.so.6 and libstdc++.so.6 out, as the AppImage excludelist requires), so the newest
 * symbol version that `gc-server` or any bundled `.so` asks for decides the oldest Linux that can
 * run Thrivima. Both libraries are forward compatible: a build that stays at or below Ubuntu
 * 22.04's versions runs on 22.04, 24.04, 26.04, Debian 12+ and their derivatives.
 *
 * Fails (exit 1) when anything in desktop/bin needs more than:
 *   GLIBC   2.35    (Ubuntu 22.04)            override: THRIVIMA_MAX_GLIBC
 *   GLIBCXX 3.4.30  (GCC 12 runtime on 22.04) override: THRIVIMA_MAX_GLIBCXX
 *   CXXABI  1.3.13                            override: THRIVIMA_MAX_CXXABI
 *
 * Usage: node scripts/check-glibc.mjs [file-or-dir ...]   (default: desktop/bin)
 */
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform !== "linux") {
  console.log("[thrivima-desktop] check-glibc: not Linux, nothing to check.");
  process.exit(0);
}

const LIMITS = {
  GLIBC: process.env.THRIVIMA_MAX_GLIBC || "2.35",
  GLIBCXX: process.env.THRIVIMA_MAX_GLIBCXX || "3.4.30",
  CXXABI: process.env.THRIVIMA_MAX_CXXABI || "1.3.13",
};

/** Numeric dotted-version compare: -1, 0 or 1. */
export function cmpVersion(a, b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

function isElf(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const b = Buffer.alloc(4);
    readSync(fd, b, 0, 4, 0);
    return b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function collect(target, out) {
  if (!existsSync(target)) return;
  const st = statSync(target);
  if (st.isDirectory()) {
    for (const name of readdirSync(target)) collect(join(target, name), out);
  } else if (st.isFile() && isElf(target)) {
    out.push(target);
  }
}

const targets = process.argv.slice(2);
const files = [];
for (const t of targets.length ? targets : [join(desktopDir, "bin")]) collect(t, files);
if (!files.length) {
  console.error("[thrivima-desktop] check-glibc: no ELF files found (build the sidecar first).");
  process.exit(1);
}

// objdump prints "(GLIBC_2.34) pthread_create" (older binutils) or " GLIBC_2.34  pthread_create".
const re = /\b(GLIBCXX|GLIBC|CXXABI)_(\d+(?:\.\d+)+)\b/;
const offenders = [];
const maxSeen = { GLIBC: "0", GLIBCXX: "0", CXXABI: "0" };

for (const file of files) {
  let out = "";
  try {
    // Undefined (imported) dynamic symbols carry the version the host must provide.
    out = execFileSync("objdump", ["-T", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch {
    continue; // not a dynamic object
  }
  for (const line of out.split("\n")) {
    if (!line.includes("*UND*")) continue;
    const m = re.exec(line);
    if (!m) continue;
    const [, lib, ver] = m;
    const sym = line.trim().split(/\s+/).pop();
    if (cmpVersion(ver, maxSeen[lib]) > 0) maxSeen[lib] = ver;
    if (cmpVersion(ver, LIMITS[lib]) > 0) offenders.push({ file: relative(desktopDir, file), lib, ver, sym });
  }
}

console.log(
  `[thrivima-desktop] check-glibc: ${files.length} ELF file(s); newest needed: ` +
    `GLIBC_${maxSeen.GLIBC}, GLIBCXX_${maxSeen.GLIBCXX}, CXXABI_${maxSeen.CXXABI} ` +
    `(limits GLIBC_${LIMITS.GLIBC}, GLIBCXX_${LIMITS.GLIBCXX}, CXXABI_${LIMITS.CXXABI}).`,
);

if (offenders.length) {
  console.error(`\n[thrivima-desktop] check-glibc FAILED: ${offenders.length} symbol(s) need a newer Linux than Ubuntu 22.04:`);
  for (const o of offenders.slice(0, 40)) console.error(`  ${o.file}: ${o.lib}_${o.ver}  ${o.sym}`);
  if (offenders.length > 40) console.error(`  ... and ${offenders.length - 40} more`);
  console.error("\nBuild the Linux sidecar and OCCT inside ubuntu:22.04 (see .github/workflows/desktop.yml).");
  process.exit(1);
}
console.log("[thrivima-desktop] check-glibc OK: runs on Ubuntu 22.04+, Debian 12+ and newer distributions.");
