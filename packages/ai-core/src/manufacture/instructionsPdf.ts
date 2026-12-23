/**
 * The instruction pages: one page per step with the exploded state drawn by
 * the software renderer (raster.ts), what moves and the fasteners involved.
 * A4 portrait. The pictures share one framing, so parts do not jump in scale
 * from page to page.
 */
import type { M16 } from "../assembly";
import type { ManufactureDoc } from "./flat";
import { buildSteps, type InstanceState, type InstructionOptions, type InstructionsPlan, type InstructionStep } from "./instructions";
import { A4, clip, newPage, type PdfPage, textWidth, wrap, writePdf } from "./pdf";
import { boundsOf, render, type RenderItem } from "./raster";
import type { Vec3 } from "../types";

export interface InstructionsPdfOptions extends InstructionOptions {
  title?: string;
  /** Printed in the footer; the time of the call when absent. */
  date?: string;
  /** Picture size in pixels (default 900 × 620). */
  picture?: [number, number];
  azimuth?: number;
  elevation?: number;
  /** Deflates picture data (zlib in Node, fflate in the browser); run-length coding without it. */
  deflate?: (b: Uint8Array) => Uint8Array;
}

export interface InstructionsResult {
  pdf: Uint8Array;
  pages: number;
  plan: InstructionsPlan;
  warnings: string[];
}

const COLORS: Record<InstanceState, [number, number, number]> = { moving: [236, 120, 20], installed: [186, 196, 210], base: [150, 162, 180], hidden: [0, 0, 0] };
const FASTENER: [number, number, number] = [37, 99, 235];
const M = 40;
const W = A4.w - 2 * M;

const identity: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

interface Drawable { id: string; positions: ArrayLike<number>; indices: ArrayLike<number>; transform: M16; fastener: boolean }

function drawables(doc: ManufactureDoc, plan: InstructionsPlan, warnings: string[]): Drawable[] {
  const asm = doc.assemblies.find((a) => a.id === plan.assembly.id)!;
  const fastenerIds = new Set(plan.steps.flatMap((s) => s.fasteners.flatMap((f) => f.instances)));
  const out: Drawable[] = [];
  const missing: string[] = [];
  for (const i of Object.values(asm.data.instances)) {
    if (i.suppressed || i.hidden || i.kind !== "part") continue;
    const body = doc.studios.find((s) => s.id === i.source.tab)?.regen?.bodies.find((b) => b.id === i.source.part);
    if (!body?.mesh || body.mesh.positions.length < 9) {
      missing.push(i.name);
      continue;
    }
    out.push({ id: i.id, positions: body.mesh.positions, indices: body.mesh.indices, transform: asm.poses?.[i.id] ?? i.transform ?? identity, fastener: fastenerIds.has(i.id) });
  }
  if (missing.length) warnings.push(`No geometry for ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? ` and ${missing.length - 6} more` : ""}: not drawn (the server has no kernel, or the part is empty).`);
  if (!asm.poses) warnings.push("The pictures use the poses saved with the instances; solve_assembly first if mates have moved them.");
  return out;
}

function pictureFor(step: InstructionStep, ds: Drawable[], bounds: { min: Vec3; max: Vec3 }, w: number, h: number, o: InstructionsPdfOptions) {
  const items: RenderItem[] = [];
  const index = new Map<string, number>();
  for (const d of ds) {
    const st = step.state[d.id];
    if (!st || st === "hidden") continue;
    index.set(d.id, items.length);
    items.push({ positions: d.positions, indices: d.indices, transform: d.transform, offset: step.offsets[d.id] ?? [0, 0, 0], color: st === "moving" && d.fastener ? FASTENER : COLORS[st] });
  }
  // An arrow from the middle of each moving part at its start to its end; fasteners share their parts' arrows by being drawn alongside.
  const arrows = step.arrows.filter((a) => index.has(a.instance)).slice(0, 8).map((a) => {
    const d = ds.find((x) => x.id === a.instance)!;
    const c = centre(d);
    return { from: [c[0] + a.from[0], c[1] + a.from[1], c[2] + a.from[2]] as Vec3, to: [c[0] + a.to[0], c[1] + a.to[1], c[2] + a.to[2]] as Vec3 };
  });
  // Framed on what this page shows: one frame for every page sized to the most exploded state left a big
  // assembly a speck on the pages that matter (a printer's ±350 mm panels shrink its toolhead page too).
  const shown = ds.filter((d) => index.has(d.id)).map((d) => ({ positions: d.positions, transform: d.transform, offsets: [step.offsets[d.id] ?? [0, 0, 0]] }));
  return render(items, { width: w, height: h, bounds: shown.length ? boundsOf(shown) : bounds, arrows, azimuth: o.azimuth, elevation: o.elevation });
}

function centre(d: Drawable): Vec3 {
  const t = d.transform, p = d.positions;
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[i + k])), (hi[k] = Math.max(hi[k], p[i + k]));
  const m: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  return [t[0] * m[0] + t[1] * m[1] + t[2] * m[2] + t[3], t[4] * m[0] + t[5] * m[1] + t[6] * m[2] + t[7], t[8] * m[0] + t[9] * m[1] + t[10] * m[2] + t[11]];
}

const ROWS = 11;

function stepPage(doc: ManufactureDoc, plan: InstructionsPlan, step: InstructionStep, picture: { width: number; height: number; rgb: Uint8Array }, title: string, date: string): PdfPage {
  const p = newPage();
  let y = A4.h - M;
  p.texts.push({ x: M, y: y - 8, size: 8, grey: 0.45, text: `${title} · ${plan.assembly.name} · assembly instructions` });
  const stepTag = `Step ${step.number} of ${step.of}`;
  p.texts.push({ x: A4.w - M - textWidth(stepTag, 8), y: y - 8, size: 8, grey: 0.45, text: stepTag });
  y -= 36;
  p.texts.push({ x: M, y, size: 24, bold: true, text: `Step ${step.number}` });
  y -= 22;
  for (const line of wrap(step.title, 13, W).slice(0, 2)) {
    p.texts.push({ x: M, y, size: 13, text: line });
    y -= 17;
  }
  y -= 6;
  const ih = (W * picture.height) / picture.width;
  p.rects.push({ x: M, y: y - ih, w: W, h: ih, stroke: [200, 205, 215], line: 0.6 });
  p.images.push({ rgb: picture.rgb, w: picture.width, h: picture.height, x: M, y: y - ih, dw: W, dh: ih });
  y -= ih + 14;
  // Legend.
  const legend: [string, [number, number, number]][] = [["moves in this step", COLORS.moving], ["fastener", FASTENER], ["already in place", COLORS.installed]];
  let lx = M;
  for (const [t, c] of legend) {
    p.rects.push({ x: lx, y: y - 1, w: 8, h: 8, fill: c });
    p.texts.push({ x: lx + 12, y, size: 8, grey: 0.35, text: t });
    lx += 12 + textWidth(t, 8) + 16;
  }
  p.texts.push({ x: lx + 4, y, size: 8, grey: 0.35, text: `Arrow: ${step.motion}` });
  y -= 24;
  // The last row sits above the footer, leaving room for the notes and the next table's heading.
  const notesHeight = step.notes.reduce((h, n) => h + 12 * wrap(n, 9, W).length, 0);
  const table = (heading: string, rows: [string, string, string][], empty: string, after: number) => {
    p.texts.push({ x: M, y, size: 11, bold: true, text: heading });
    y -= 6;
    p.rects.push({ x: M, y: y - 0.5, w: W, h: 0.5, fill: [180, 186, 198] });
    y -= 13;
    if (!rows.length) {
      p.texts.push({ x: M, y, size: 10, grey: 0.45, text: empty });
      y -= 16;
    }
    const fit = Math.max(1, Math.floor((y - (M / 2 + 18) - after - notesHeight) / 15) - 1);
    const max = rows.length > Math.min(ROWS, fit) ? Math.min(ROWS, fit) : rows.length;
    const shown = rows.slice(0, max);
    for (const [qty, name, note] of shown) {
      p.texts.push({ x: M, y, size: 10, bold: true, text: qty });
      p.texts.push({ x: M + 40, y, size: 10, text: clip(name, 10, W - 40 - 190) });
      if (note) p.texts.push({ x: M + W - 180, y, size: 9, grey: 0.4, text: clip(note, 9, 180) });
      y -= 15;
    }
    if (rows.length > max) {
      p.texts.push({ x: M + 40, y, size: 9, grey: 0.4, text: `and ${rows.length - max} more` });
      y -= 15;
    }
    y -= 8;
  };
  table("Parts", step.parts.map((x) => [`${x.quantity} ×`, x.name, step.motion]), "No parts: only fasteners move in this step.", 3 * 15 + 27);
  table("Fasteners", step.fasteners.map((x) => [`${x.quantity} ×`, x.name, x.via === "mated" ? "joined to a part in this step" : "moves in this step"]), "None in this step.", 0);
  for (const n of step.notes) {
    for (const line of wrap(n, 9, W)) {
      p.texts.push({ x: M, y, size: 9, grey: 0.4, text: line });
      y -= 12;
    }
  }
  p.texts.push({ x: M, y: M / 2, size: 8, grey: 0.5, text: `${doc.name} · ${plan.assembly.name} · ${date}` });
  const pg = `page ${step.number} of ${step.of}`;
  p.texts.push({ x: A4.w - M - textWidth(pg, 8), y: M / 2, size: 8, grey: 0.5, text: pg });
  return p;
}

/** The pages made one at a time (a browser yields between them), or why the PDF cannot be made. */
export function prepareInstructions(doc: ManufactureDoc, o: InstructionsPdfOptions = {}): { plan: InstructionsPlan; warnings: string[]; pages: number; page(i: number): PdfPage; finish(pages: PdfPage[]): Uint8Array } | { error: string } {
  const plan = buildSteps(doc, o);
  if ("error" in plan) return plan;
  const warnings = [...plan.warnings];
  const ds = drawables(doc, plan, warnings);
  if (!ds.length) return { error: `${plan.assembly.name} has no geometry to draw: the instances' parts have no mesh (this server has no geometry kernel, or the parts are empty).` };
  const offsets = new Map<string, Vec3[]>();
  for (const s of plan.steps) for (const d of ds) (offsets.get(d.id) ?? offsets.set(d.id, []).get(d.id)!).push(s.offsets[d.id] ?? [0, 0, 0]);
  const bounds = boundsOf(ds.map((d) => ({ positions: d.positions, transform: d.transform, offsets: offsets.get(d.id) ?? [[0, 0, 0]] })));
  const [pw, ph] = o.picture ?? [900, 620];
  const date = o.date ?? new Date().toISOString().slice(0, 10);
  const title = o.title ?? doc.name;
  return {
    plan, warnings, pages: plan.steps.length,
    page: (i) => stepPage(doc, plan, plan.steps[i], pictureFor(plan.steps[i], ds, bounds, pw, ph, o), title, date),
    finish: (pages) => writePdf(pages, { title: `${title}: assembly instructions`, subject: plan.assembly.name, author: "Thrivima", created: new Date(`${date}T00:00:00Z`) }, o.deflate),
  };
}

/** The instruction PDF of an assembly, or why it cannot be made. */
export function instructionsPdf(doc: ManufactureDoc, o: InstructionsPdfOptions = {}): InstructionsResult | { error: string } {
  const p = prepareInstructions(doc, o);
  if ("error" in p) return p;
  const pages = Array.from({ length: p.pages }, (_, i) => p.page(i));
  return { pdf: p.finish(pages), pages: pages.length, plan: p.plan, warnings: p.warnings };
}
