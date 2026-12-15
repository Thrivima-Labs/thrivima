#!/usr/bin/env node
/**
 * Generates Thrivima Desktop application icons (`desktop/build/icon.svg`,
 * `icon.png` 512x512, and `icon.ico` multi-resolution Windows icon) from the
 * official Thrivima brand vector mark.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = join(desktopDir, "build");
mkdirSync(buildDir, { recursive: true });

// Thrivima brand mark on a rounded dark bench tile (#0f100e) for crisp visibility across all OS docks & taskbars.
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#171915"/>
      <stop offset="100%" stop-color="#0d0e0c"/>
    </linearGradient>
    <linearGradient id="t" gradientUnits="userSpaceOnUse" x1="0.0" y1="50.0" x2="144.3" y2="33.3">
      <stop offset="0" stop-color="#1f6fe6"/>
      <stop offset="1" stop-color="#13dcf5"/>
    </linearGradient>
    <linearGradient id="l" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#081d5e"/>
      <stop offset="1" stop-color="#0b2f88"/>
    </linearGradient>
    <linearGradient id="r" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0" stop-color="#1252cf"/>
      <stop offset="1" stop-color="#1f78f0"/>
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="108" fill="url(#bg)" stroke="#2c2f28" stroke-width="8"/>
  <g transform="translate(113, 88) scale(1.65)">
    <path d="M0.00 50.00 L0.00 83.33 L57.74 116.67 L57.74 183.33 L86.60 200.00 L86.60 100.00 Z" fill="url(#l)"/>
    <path d="M86.60 100.00 L86.60 200.00 L115.47 183.33 L115.47 116.67 L173.21 83.33 L173.21 50.00 Z" fill="url(#r)"/>
    <path d="M86.60 100.00 L173.21 50.00 L144.34 33.33 L70.73 75.83 L41.86 59.17 L115.47 16.67 L86.60 0.00 L0.00 50.00 Z" fill="url(#t)"/>
  </g>
</svg>
`;

const svgPath = join(buildDir, "icon.svg");
const png512Path = join(buildDir, "icon.png");
const png256Path = join(buildDir, "icon-256.png");
const png64Path = join(buildDir, "icon-64.png");
const png32Path = join(buildDir, "icon-32.png");
const icoPath = join(buildDir, "icon.ico");

writeFileSync(svgPath, ICON_SVG);

function buildIcoFromPngs(entries) {
  // Standard Windows ICO container holding PNG payloads (Vista+ / Win 10 / Win 11 standard).
  const count = entries.length;
  const header = Buffer.alloc(6 + count * 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  let dataOffset = header.length;
  const payloads = [];
  entries.forEach(({ size, bytes }, idx) => {
    const base = 6 + idx * 16;
    header.writeUInt8(size >= 256 ? 0 : size, base + 0); // width (0 means 256)
    header.writeUInt8(size >= 256 ? 0 : size, base + 1); // height
    header.writeUInt8(0, base + 2); // palette
    header.writeUInt8(0, base + 3); // reserved
    header.writeUInt16LE(1, base + 4); // color planes
    header.writeUInt16LE(32, base + 6); // bits per pixel
    header.writeUInt32LE(bytes.length, base + 8);
    header.writeUInt32LE(dataOffset, base + 12);
    dataOffset += bytes.length;
    payloads.push(bytes);
  });

  return Buffer.concat([header, ...payloads]);
}

function renderWithConvert(size, outPath) {
  execFileSync("convert", ["-background", "none", "-density", "384", svgPath, "-resize", `${size}x${size}`, outPath], {
    stdio: "ignore",
  });
}

renderWithConvert(512, png512Path);
renderWithConvert(256, png256Path);
renderWithConvert(64, png64Path);
renderWithConvert(32, png32Path);

const icoBytes = buildIcoFromPngs([
  { size: 256, bytes: readFileSync(png256Path) },
  { size: 64, bytes: readFileSync(png64Path) },
  { size: 32, bytes: readFileSync(png32Path) },
]);
writeFileSync(icoPath, icoBytes);
rmSync(png256Path, { force: true });
rmSync(png64Path, { force: true });
rmSync(png32Path, { force: true });

console.log(`[thrivima-desktop] Generated icons in ${buildDir}: icon.svg, icon.png (512x512), icon.ico`);
