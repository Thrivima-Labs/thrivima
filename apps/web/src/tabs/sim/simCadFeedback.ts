/**
 * Pure closed-loop helpers connecting Component (`part_studio`), Assembly (`assembly`),
 * and Physics Simulation (`sim`) tabs:
 * - Build exact `FeaEntry` force load ops matching `sync_sim_load_to_fea` in `@graphicad/ai-core`
 * - Build undoable material-update ops on Component `collections.parts`
 * - Map Assembly simulation joint peaks onto `JointsPanel` rows
 * - Format Component status bar badges & pick the highest-loaded link for 1-click FEA transfer
 * - Create a linked `sim` tab directly from an Assembly tab
 */
import { FEA_COLLECTION, type FeaEntry } from "@graphicad/ai-core/src/fea";
import {
  mjcfName,
  normalizeSimConfig,
  SIM_COLLECTIONS,
  type SimAssemblyFeedback,
  type SimComponentFeedback,
  type SimLinkFeedback,
} from "@graphicad/ai-core/src/sim";
import { orderedTabs, type Document, type Op, type Tab } from "../../doc/types";
import type { RegenBody } from "../../partstudio/regen";
import { PARTS_COLLECTION } from "../../partstudio/partProps";
import { defaultTabName, newTabId, type OrderBetween } from "../../shell/tabs";

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export interface SimFeaLoadBuildResult {
  op: Op;
  loadId: string;
  forceN: number;
  forceSource: "peak_contact_force" | "joint_torque_reaction" | "gravity_weight";
  faces: string[];
  entry: FeaEntry;
}

export interface SimJointPeakBadge {
  peak_torque: number;
  rated_effort?: number;
  saturated: boolean;
  simTabId: string;
  simTabName: string;
  stale: boolean;
}

export interface SimComponentStatusBadge {
  label: string;
  tone: "neutral" | "accent" | "success" | "warning" | "danger";
  tooltip: string;
}

/** Characteristic half-span lever arm (m) from a body's vertex positions, clamped to [0.01, 2.0] m. */
export function bodyLeverArmM(body?: Pick<RegenBody, "positions"> | null): number {
  const pos = body?.positions;
  if (!pos || pos.length < 3) return 0.1;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const spanMm = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  if (!Number.isFinite(spanMm) || spanMm <= 0) return 0.1;
  return Math.min(2.0, Math.max(0.01, spanMm / 2 / 1000));
}

/** Auto-pick the best target face ref on a rebuilt body (highest planar face by Z, tie-broken by area). */
export function pickSimLoadFaceRefs(body?: Pick<RegenBody, "faceInfo"> | null): string[] {
  const faces = body?.faceInfo ?? [];
  if (!faces.length) return [];
  const planar = faces.filter((f) => f.type === "plane");
  const pool = planar.length > 0 ? planar : faces;
  const best = [...pool].sort((a, b) => {
    const za = a.origin?.[2] ?? -Infinity;
    const zb = b.origin?.[2] ?? -Infinity;
    if (Math.abs(zb - za) > 1e-6) return zb - za;
    return (b.area ?? 0) - (a.area ?? 0);
  })[0];
  return best?.ref ? [best.ref] : [];
}

/**
 * Build an undoable `Op::SetEntry` writing a MuJoCo peak contact or joint reaction force load
 * into `collections.fea` on the originating Component (`part_studio`) tab, using the exact schema
 * written by `sync_sim_load_to_fea` in `@graphicad/ai-core`.
 */
export function buildSimFeaLoadOp(opts: {
  simTabId: string;
  runId: string | null;
  link: SimLinkFeedback;
  body?: Pick<RegenBody, "positions" | "faceInfo"> | null;
  preferredFaces?: readonly string[];
  direction?: string | [number, number, number];
  safetyMultiplier?: number;
}): SimFeaLoadBuildResult {
  const { simTabId, runId, link, body } = opts;
  const leverArmM = bodyLeverArmM(body);
  const peakJointTorqueNm = link.adjacent_joints.reduce((mx, j) => Math.max(mx, j.peak_torque || 0), 0);

  let rawForceN: number;
  let forceSource: SimFeaLoadBuildResult["forceSource"];
  if (link.peak_contact_force_n > 0) {
    rawForceN = link.peak_contact_force_n;
    forceSource = "peak_contact_force";
  } else if (peakJointTorqueNm > 0) {
    rawForceN = peakJointTorqueNm / leverArmM;
    forceSource = "joint_torque_reaction";
  } else {
    rawForceN = Math.max(0.01, link.mass_kg * 9.81);
    forceSource = "gravity_weight";
  }

  const mult = typeof opts.safetyMultiplier === "number" && Number.isFinite(opts.safetyMultiplier) && opts.safetyMultiplier > 0
    ? opts.safetyMultiplier
    : 1.0;
  const forceN = Math.max(0.001, r3(rawForceN * mult));
  const faces = opts.preferredFaces?.length ? [...opts.preferredFaces] : pickSimLoadFaceRefs(body);
  const direction = opts.direction ?? "-z";
  const loadId = `sim_load_${mjcfName(link.body, "link")}`;
  const loadName = `Sim load: ${link.part_name || link.body} (${forceN} N)`;

  const entry: FeaEntry = {
    kind: "load",
    type: "force",
    name: loadName,
    faces,
    force_n: forceN,
    direction,
    sim_source: {
      sim_tab: simTabId,
      run_id: runId ?? "live",
      body: link.body,
      part_id: link.part_id,
      source: forceSource,
      peak_contact_force_n: link.peak_contact_force_n,
      peak_joint_torque_nm: r4(peakJointTorqueNm),
      ...(forceSource === "joint_torque_reaction" ? { lever_arm_m: r4(leverArmM) } : {}),
      ...(mult !== 1 ? { safety_multiplier: mult } : {}),
    },
  };

  return {
    op: {
      op: "set_entry",
      tab: link.part_studio_tab,
      collection: FEA_COLLECTION,
      id: loadId,
      value: entry,
    },
    loadId,
    forceN,
    forceSource,
    faces,
    entry,
  };
}

/**
 * Build an undoable `Op::SetEntry` that updates a part's material in its Component tab's
 * `collections.parts` entry while preserving existing properties (`name`, `color`, etc.).
 */
export function buildPartMaterialOp(
  doc: Document,
  partStudioTabId: string,
  partId: string,
  material: string,
): Op | null {
  if (!partStudioTabId || !partId) return null;
  const tab = doc.tabs[partStudioTabId];
  if (!tab || tab.kind.type !== "part_studio") return null;
  const raw = (tab.kind.collections?.[PARTS_COLLECTION]?.[partId] ?? {}) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...raw };
  const trimmed = material.trim();
  delete next.density;
  delete next.infill;
  delete next.bought_mass_g;
  if (trimmed) {
    next.material = trimmed;
  } else {
    delete next.material;
  }
  return {
    op: "set_entry",
    tab: partStudioTabId,
    collection: PARTS_COLLECTION,
    id: partId,
    value: Object.keys(next).length ? next : null,
  };
}

/** Map simulated peak joint torques onto Assembly joint mate IDs (for `JointsPanel` badges). */
export function mapAssemblySimJointPeaks(
  feedback: readonly SimAssemblyFeedback[],
  mates: readonly { id: string; name: string }[],
): Record<string, SimJointPeakBadge> {
  const out: Record<string, SimJointPeakBadge> = {};
  const primary = feedback.find((fb) => fb.jointPeaks.length > 0) ?? feedback[0];
  if (!primary || !primary.jointPeaks.length) return out;

  for (const m of mates) {
    const ml = m.name.toLowerCase();
    const mj = mjcfName(m.name, "joint");
    const hit =
      primary.jointPeaks.find((jp) => jp.joint === m.id) ??
      primary.jointPeaks.find((jp) => jp.joint === m.name) ??
      primary.jointPeaks.find((jp) => jp.joint.toLowerCase() === ml) ??
      primary.jointPeaks.find((jp) => mjcfName(jp.joint, "joint") === mj);
    if (hit) {
      out[m.id] = {
        peak_torque: hit.peak_torque,
        rated_effort: hit.rated_effort,
        saturated: hit.saturated,
        simTabId: primary.simTabId,
        simTabName: primary.simTabName,
        stale: primary.stale,
      };
    }
  }
  return out;
}

/** Pick the highest-loaded link across all Simulation feedback items referencing a Component tab. */
export function pickTopSimComponentLink(
  feedback: readonly SimComponentFeedback[],
): { fb: SimComponentFeedback; link: SimLinkFeedback } | null {
  let best: { fb: SimComponentFeedback; link: SimLinkFeedback; score: [number, number, number] } | null = null;
  for (const fb of feedback) {
    for (const link of fb.links) {
      const peakTorque = link.adjacent_joints.reduce((mx, j) => Math.max(mx, j.peak_torque || 0), 0);
      const score: [number, number, number] = [link.peak_contact_force_n || 0, peakTorque, link.mass_kg || 0];
      if (
        !best ||
        score[0] > best.score[0] ||
        (score[0] === best.score[0] && score[1] > best.score[1]) ||
        (score[0] === best.score[0] && score[1] === best.score[1] && score[2] > best.score[2])
      ) {
        best = { fb, link, score };
      }
    }
  }
  return best ? { fb: best.fb, link: best.link } : null;
}

/** Format a compact, low-noise status bar badge for a Component participating in simulations. */
export function formatSimComponentStatus(
  feedback: readonly SimComponentFeedback[],
): SimComponentStatusBadge | null {
  if (!feedback.length) return null;
  const anyDiverged = feedback.some((f) => f.diverged);
  const anyTipped = feedback.some((f) => f.tippedOver);
  const allSaturated = [...new Set(feedback.flatMap((f) => f.saturatedJoints))];
  const anyStale = feedback.some((f) => f.stale);
  const hasRun = feedback.some((f) => f.runId != null);
  const maxContact = Math.max(0, ...feedback.map((f) => f.maxContactForceN || 0));
  const maxTorque = Math.max(0, ...feedback.map((f) => f.maxJointTorqueNm || 0));

  const metricParts: string[] = [];
  if (maxContact > 0) metricParts.push(`${maxContact >= 100 ? maxContact.toFixed(0) : maxContact.toFixed(1)} N`);
  if (maxTorque > 0) metricParts.push(`${maxTorque.toFixed(1)} N·m`);
  const metrics = metricParts.join(" · ");

  if (anyDiverged) {
    return {
      label: "Sim diverged",
      tone: "danger",
      tooltip: "Latest MuJoCo simulation diverged. Click for feedback & links.",
    };
  }
  if (anyTipped) {
    return {
      label: "Sim tipped",
      tone: "danger",
      tooltip: "Assembly tipped over in latest simulation. Click for feedback & links.",
    };
  }
  if (allSaturated.length > 0) {
    return {
      label: metrics ? `Sim saturated · ${metrics}` : "Sim saturated",
      tone: "warning",
      tooltip: `Joint torque saturated (${allSaturated.join(", ")}). Click for simulation feedback.`,
    };
  }
  if (anyStale) {
    return {
      label: metrics ? `Sim stale · ${metrics}` : "Sim stale",
      tone: "warning",
      tooltip: "Component or assembly changed since the last simulation run. Click for details.",
    };
  }
  if (hasRun) {
    return {
      label: metrics ? `Sim: ${metrics}` : "Sim: OK",
      tone: "success",
      tooltip: "Up-to-date MuJoCo simulation feedback. Click to inspect loads or transfer to FEA.",
    };
  }
  return {
    label: "Sim linked",
    tone: "neutral",
    tooltip: `Linked to ${feedback[0].simTabName} (${feedback[0].assemblyTabName}). No saved run yet.`,
  };
}

/** Build an undoable `Op::CreateTab` creating a new `sim` tab bound to an Assembly tab. */
export function buildCreateSimTabOp(
  doc: Document,
  asmTabId: string,
  hasDrive: boolean,
  orderBetween: OrderBetween,
): { op: Op; tabId: string; tabName: string } {
  const tabs = orderedTabs(doc);
  const tabId = newTabId("sim");
  const tabName = defaultTabName("sim", tabs);
  const config = normalizeSimConfig({ assembly_tab: asmTabId, floating_base: hasDrive });
  const tab: Tab = {
    id: tabId,
    name: tabName,
    order: orderBetween(tabs.at(-1)?.order ?? null, null),
    kind: {
      type: "sim",
      collections: { [SIM_COLLECTIONS.config]: { main: config } },
    },
  };
  return { op: { op: "create_tab", tab }, tabId, tabName };
}
