/**
 * Browser-side FEA heatmap preview renderer for inline AI Assistant chat cards.
 *
 * Renders the solved `FeaFieldData` using a lightweight isometric Gouraud
 * z-buffer rasteriser onto an HTML5 `<canvas>` with a crisp legend overlay,
 * publishes the decoded 3D field to `feaStore` (syncing the Analysis -> Stress
 * panel live), and returns a compact `FeaCardSummary` for the chat message.
 */
import type { FeaEntry } from "@graphicad/ai-core/src/fea";
import {
  colorize,
  decodeField,
  deformedPositions,
  formatFieldValue,
  legendOf,
  legendT,
  rainbow,
  FEA_FIELD_INFO,
  type FeaFieldData,
  type FeaFieldName,
  type FeaLegend,
} from "@graphicad/ai-core/src/feaField";
import { feaWords, trustOf } from "@graphicad/ai-core/src/verdict";
import type { RegenBody } from "../../partstudio/regen";
import { buildFeaBoundaryPlan } from "../../partstudio/analysis/feaDiagnostics";
import {
  setStoredFea,
  storeFeaPreviews,
  type FeaCardSummary,
  type FeaPreviewSet,
} from "../../partstudio/analysis/feaStore";
import { recordLocalFeaRun } from "../../partstudio/analysis/feaHistory";
import { modelKeyOf } from "../../shell/verdictBandState";

const SHORT_LABEL: Record<FeaFieldName, string> = {
  safety_factor: "Safety factor",
  von_mises: "von Mises (MPa)",
  displacement: "Displacement (mm)",
  layer_stress: "Layer stress (MPa)",
};

/** Fast isometric Gouraud vertex-coloured z-buffer rasteriser into RGBA ImageData. */
function rasterizeFeaIso(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  colors: Float32Array,
  width: number,
  height: number,
  rightReserve: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  // Subtle light studio gradient backdrop so all rainbow stress bands read clearly.
  for (let y = 0; y < height; y++) {
    const f = y / Math.max(1, height - 1);
    const r = Math.round(237 - f * 17);
    const g = Math.round(241 - f * 15);
    const b = Math.round(247 - f * 13);
    let row = y * width * 4;
    for (let x = 0; x < width; x++) {
      rgba[row] = r;
      rgba[row + 1] = g;
      rgba[row + 2] = b;
      rgba[row + 3] = 255;
      row += 4;
    }
  }

  // Isometric camera (Z-up) and two-light directional rig.
  const ex = 0.5625, ey = -0.6750, ez = 0.4775; // norm([1, -1.2, 0.85])
  const rx = 0.7682, ry = 0.6402, rz = 0;       // norm(cross(-eye, [0,0,1]))
  const ux = -0.3057, uy = 0.3669, uz = 0.8786; // cross(right, -eye)
  const l1x = 0.3714, l1y = -0.6190, l1z = 0.6933;
  const l2x = -0.7746, l2y = 0.5164, l2z = 0.3651;

  const nVerts = (positions.length / 3) | 0;
  const px = new Float32Array(nVerts);
  const py = new Float32Array(nVerts);
  const pz = new Float32Array(nVerts);
  const vr = new Float32Array(nVerts);
  const vg = new Float32Array(nVerts);
  const vb = new Float32Array(nVerts);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const i3 = i * 3;
    const x = positions[i3], y = positions[i3 + 1], z = positions[i3 + 2];
    const sx = x * rx + y * ry + z * rz;
    const sy = x * ux + y * uy + z * uz;
    px[i] = sx;
    py[i] = sy;
    pz[i] = x * ex + y * ey + z * ez;
    if (sx < minX) minX = sx;
    if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy;
    if (sy > maxY) maxY = sy;

    let nx = normals[i3] ?? 0, ny = normals[i3 + 1] ?? 0, nz = normals[i3 + 2] ?? 1;
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-6) { nx /= nl; ny /= nl; nz /= nl; } else { nx = 0; ny = 0; nz = 1; }
    const shade = Math.min(1.08, 0.42 + 0.48 * Math.abs(nx * l1x + ny * l1y + nz * l1z) + 0.15 * Math.max(0, nx * l2x + ny * l2y + nz * l2z));
    vr[i] = Math.min(255, colors[i3] * 255 * shade);
    vg[i] = Math.min(255, colors[i3 + 1] * 255 * shade);
    vb[i] = Math.min(255, colors[i3 + 2] * 255 * shade);
  }
  if (!nVerts || !Number.isFinite(minX)) return rgba;

  const pad = 16;
  const availW = Math.max(40, width - rightReserve - pad * 2);
  const availH = Math.max(40, height - pad * 2);
  const scale = Math.min(availW / (maxX - minX || 1), availH / (maxY - minY || 1));
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const ox = pad + availW * 0.5;
  const oy = pad + availH * 0.5;
  for (let i = 0; i < nVerts; i++) {
    px[i] = ox + (px[i] - cx) * scale;
    py[i] = oy - (py[i] - cy) * scale;
  }

  const zbuf = new Float32Array(width * height);
  zbuf.fill(-Infinity);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const ax = px[a], ay = py[a], bx = px[b], by = py[b], cx0 = px[c], cy0 = py[c];
    const area = (bx - ax) * (cy0 - ay) - (cx0 - ax) * (by - ay);
    if (Math.abs(area) < 1e-4) continue;
    const inv = 1 / area;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx0)));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx0)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy0)));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy0)));
    const az = pz[a], bz = pz[b], cz = pz[c];
    const ar = vr[a], ag = vg[a], ab = vb[a];
    const br = vr[b], bg = vg[b], bb = vb[b];
    const cr = vr[c], cg = vg[c], cb = vb[c];
    for (let y = y0; y <= y1; y++) {
      const py0 = y + 0.5;
      let idx = y * width + x0;
      for (let x = x0; x <= x1; x++, idx++) {
        const px0 = x + 0.5;
        const w0 = ((bx - px0) * (cy0 - py0) - (cx0 - px0) * (by - py0)) * inv;
        const w1 = ((cx0 - px0) * (ay - py0) - (ax - px0) * (cy0 - py0)) * inv;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        const z = w0 * az + w1 * bz + w2 * cz;
        if (z <= zbuf[idx]) continue;
        zbuf[idx] = z;
        const p4 = idx * 4;
        rgba[p4] = w0 * ar + w1 * br + w2 * cr;
        rgba[p4 + 1] = w0 * ag + w1 * bg + w2 * cg;
        rgba[p4 + 2] = w0 * ab + w1 * bb + w2 * cb;
      }
    }
  }
  return rgba;
}

/** Render one FEA field frame with a crisp legend bar into a PNG data URL. */
export function renderFeaPreviewImage(
  field: FeaFieldData,
  which: FeaFieldName,
  opts: { t?: number; width?: number; height?: number } = {},
): string | null {
  if (typeof document === "undefined") return null;
  const W = opts.width ?? 560;
  const H = opts.height ?? 360;
  const t = opts.t ?? 0;
  const values = field.channels[which];
  if (!values?.length || !field.positions.length || !field.indices.length) return null;

  let legend: FeaLegend;
  try {
    legend = legendOf(which, values);
  } catch {
    return null;
  }

  const scale = field.deform.default_scale;
  const positions = t > 0 ? deformedPositions(field.positions, field.displacement, scale, t) : field.positions;
  const colors = colorize(values, legend);
  const pad = 10;
  const cardW = W >= 360 ? 108 : 0;

  const rgba = rasterizeFeaIso(positions, field.normals, field.indices, colors, W, H, cardW ? cardW + pad : 0);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const imgData = ctx.createImageData(W, H);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);

  if (cardW > 0) {
    // Paint a crisp vector legend bar + title card on the right edge.
    const barW = 14;
    const barH = Math.round(H * 0.56);
    const cardX = W - cardW - pad;
    const cardY = Math.round((H - (barH + 46)) / 2);

    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 1;
    roundRect(ctx, cardX, cardY, cardW, barH + 46, 8);
    ctx.fill();
    ctx.stroke();

    // check-ui-allow raw-hex: fixed PNG legend overlay ink on dark card
    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(SHORT_LABEL[which], cardX + 8, cardY + 7, cardW - 16);

    const barX = cardX + 10;
    const barY = cardY + 26;
    for (let y = 0; y < barH; y++) {
      const v = legend.max - ((legend.max - legend.min) * y) / Math.max(1, barH - 1);
      const [r, g, b] = rainbow(legendT(v, legend));
      ctx.fillStyle = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
      ctx.fillRect(barX, barY + y, barW, 1);
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.strokeRect(barX, barY, barW, barH);

    // check-ui-allow raw-hex: fixed PNG legend tick label ink
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    const units = FEA_FIELD_INFO[which].units;
    for (let i = 0; i < 5; i++) {
      const tickV = legend.ticks[4 - i];
      const ty = barY + (barH * i) / 4;
      ctx.fillStyle = "rgba(226, 232, 240, 0.65)";
      ctx.fillRect(barX + barW + 1, Math.round(ty), 3, 1);
      // check-ui-allow raw-hex: fixed PNG legend tick value ink
      ctx.fillStyle = "#f1f5f9";
      ctx.fillText(formatFieldValue(tickV, "", which), barX + barW + 7, ty, cardW - barW - 22);
    }

    if (t > 0) {
      const badge = `Deformed ×${Math.round(scale * 10) / 10}${units ? ` (${formatFieldValue(field.deform.max_displacement_mm, units, which)})` : ""}`;
      ctx.font = "600 10px system-ui, -apple-system, sans-serif";
      const tw = ctx.measureText(badge).width + 14;
      ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
      roundRect(ctx, 10, H - 28, tw, 20, 10);
      ctx.fill();
      // check-ui-allow raw-hex: fixed PNG badge ink
      ctx.fillStyle = "#f8fafc";
      ctx.textBaseline = "middle";
      ctx.fillText(badge, 17, H - 18);
    }

    ctx.restore();
  }
  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function stableKey(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableKey).join(",")}]`;
  if (v && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stableKey(rec[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

let cardSeq = 0;

/**
 * Decode an Assistant FEA solve response, update `feaStore`, render inline
 * heatmap previews, and return a compact `FeaCardSummary` for the chat reply.
 */
export function publishAssistantFeaResult(opts: {
  docId: string;
  tabId: string;
  out: Record<string, unknown>;
  setup: Record<string, FeaEntry>;
  target: number;
  bodies?: readonly RegenBody[];
  partName?: string;
}): FeaCardSummary | null {
  const { docId, tabId, out, setup, target, bodies = [], partName } = opts;
  const sf = out.min_safety_factor as Record<string, unknown> | undefined;
  if (!sf || sf.value == null) return null;

  let field: FeaFieldData | null = null;
  const rawField = out.field as Record<string, unknown> | undefined;
  if (rawField && !rawField.unchanged) {
    try {
      field = decodeField(rawField);
    } catch {
      field = null;
    }
  }

  const setupKey = stableKey(setup);
  const resultKey = modelKeyOf(bodies);
  const stored = setStoredFea({
    docId,
    tabId,
    out,
    field,
    setupKey,
    resultKey,
    target,
    source: "assistant",
  });

  const cardId = `feac_${Date.now().toString(36)}_${++cardSeq}`;
  let thumbUrl: string | null = null;
  if (stored.field) {
    const previews: FeaPreviewSet = {};
    const sfImg = renderFeaPreviewImage(stored.field, "safety_factor", { t: 0 });
    const vmImg = renderFeaPreviewImage(stored.field, "von_mises", { t: 0 });
    const dfImg = renderFeaPreviewImage(stored.field, "displacement", { t: 1 });
    if (sfImg) {
      previews.safety_factor = sfImg;
      thumbUrl = renderFeaPreviewImage(stored.field, "safety_factor", { t: 0, width: 240, height: 150 }) ?? sfImg;
    }
    if (vmImg) previews.von_mises = vmImg;
    if (dfImg) previews.displacement = dfImg;
    if (Object.keys(previews).length) storeFeaPreviews(cardId, previews);
  }

  recordLocalFeaRun({
    docId,
    tabId,
    out,
    setup,
    target,
    source: "assistant",
    field: stored.field,
    partName,
    thumbnailDataUrl: thumbUrl,
  });

  const applied = (out.equilibrium as { applied_n?: number[] } | undefined)?.applied_n;
  const w = feaWords({
    trust: trustOf(out),
    sf: stored.metrics.minSafetyFactor,
    target,
    governedBy: stored.metrics.governedBy,
    heightMm: stored.metrics.criticalHeightMm,
    deflectionMm: stored.metrics.maxDeflectionMm,
    appliedN: applied ? Math.hypot(...applied) : undefined,
  });

  const plan = bodies.length ? buildFeaBoundaryPlan(setup, bodies) : null;
  const matName = String((out.material as Record<string, unknown> | undefined)?.name ?? setup.study?.material ?? "");

  return {
    cardId,
    docId,
    tabId,
    ...(partName || typeof (out.part as Record<string, unknown> | undefined)?.name === "string"
      ? { partName: partName ?? String((out.part as Record<string, unknown>).name) }
      : {}),
    ...(matName ? { material: matName } : {}),
    verdict: w.verdict,
    verdictLabel: w.label,
    headline: w.headline,
    minSafetyFactor: stored.metrics.minSafetyFactor,
    targetSafetyFactor: target,
    maxVonMisesMpa: stored.metrics.maxVonMisesMpa,
    maxDeflectionMm: stored.metrics.maxDeflectionMm,
    governedBy: stored.metrics.governedBy,
    criticalHeightMm: stored.metrics.criticalHeightMm,
    weakSpotMm: stored.metrics.weakSpotMm,
    ...(stored.previous
      ? {
          delta: {
            prevSf: stored.previous.minSafetyFactor,
            prevStressMpa: stored.previous.maxVonMisesMpa,
            prevDeflMm: stored.previous.maxDeflectionMm,
          },
        }
      : {}),
    ...(plan?.warnings.length ? { setupWarnings: plan.warnings.map((x) => x.message) } : {}),
  };
}
