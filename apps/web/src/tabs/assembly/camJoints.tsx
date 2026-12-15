/**
 * The Assembly tab's side of ai-core's joint tools (jointTools.ts): a cam from
 * the Relation dialog, the cams' readouts in the Joints panel (stroke in mm,
 * where the follower is while the driver is dragged), joints made as built
 * from the instance menu, and a joint's usable range. The same request
 * builders and sweep as the MCP tools, so both say the same numbers. Cam
 * kinematics run in the interference worker (kernel/interference.ts).
 */
import { phrase } from "../../i18n";
import { useEffect, useState } from "react";
import { assemblyData, type AssemblySolve, type Instance as AsmInstance } from "@graphicad/ai-core/src/assembly";
import { asBuiltConnectors, camSetupRequest, camWhy, sweepJoint, type CamReport } from "@graphicad/ai-core/src/jointTools";
import type { Document, Frame, Op } from "@graphicad/ai-core";
import type { MenuItem } from "../../ui";
import { camKinematics } from "../../kernel/interference";
import { boxOf, IDENT, mateKindInfo, type Instance, type M16, type Mate } from "./model";
import type { JointView } from "./JointsPanel";

export interface CamSpec {
  driver: string;
  follower: string;
  sketch: string;
  followerType: "translating" | "rotating";
  armLength?: number;
}

type Collections = Record<string, Record<string, unknown>>;
const err = (v: unknown) => (v && typeof v === "object" && "error" in v ? String((v as { error: unknown }).error) : null);
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Sketches of the Component the driver's moving part comes from: the profiles a cam can take. */
export function camSketches(doc: Document, collections: Collections, driver: string): { id: string; name: string }[] {
  const d = assemblyData(collections);
  const m = d.mates[driver];
  if (!m) return [];
  const sides = [d.connectors[m.a]?.instance, d.connectors[m.b]?.instance].map((id) => (id ? d.instances[id] : undefined));
  const cam = sides.find((i) => i && !i.fixed) ?? sides[1];
  const ps = cam && doc.tabs[cam.source.tab];
  if (ps?.kind.type !== "part_studio") return [];
  return Object.values(ps.kind.features)
    .filter((f) => f.kind === "sketch" && !f.suppressed)
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map((f) => ({ id: f.id, name: f.name }));
}

/**
 * Build a cam relation from the dialog's choices at the pose on screen: the request ai-core's add_cam_coupling
 * makes, set up by the kernel. Refusals come back with the reason and the angle.
 */
export async function buildCam(o: {
  doc: Document;
  collections: Collections;
  asm: unknown;
  spec: CamSpec;
  id: string;
  name: string;
  planesOf: (inst: Instance) => Record<string, Frame> | undefined;
  positionsOf: (inst: Instance) => Float32Array | undefined;
}): Promise<{ relation?: Record<string, unknown>; report?: CamReport; error?: string }> {
  const d = assemblyData(o.collections);
  const driver = d.mates[o.spec.driver], follower = d.mates[o.spec.follower];
  if (!driver || !follower) return { error: "Choose the driving revolute and the follower's joint" };
  const box = (inst: AsmInstance | undefined) => {
    const p = inst && o.positionsOf(inst as unknown as Instance);
    const b = p ? boxOf(p, IDENT) : null;
    return b ? { min: b.min as [number, number, number], max: b.max as [number, number, number] } : undefined;
  };
  const sides = (m: Mate) => [d.connectors[m.a]?.instance, d.connectors[m.b]?.instance];
  const camId = sides(driver as unknown as Mate).find((id) => id && !sides(follower as unknown as Mate).includes(id));
  const folId = sides(follower as unknown as Mate).find((id) => id && !sides(driver as unknown as Mate).includes(id));
  const cam = camId ? d.instances[camId] : undefined, fol = folId ? d.instances[folId] : undefined;
  const req = camSetupRequest(o.doc, d, { driver, follower, followerType: o.spec.followerType, armLength: o.spec.armLength, sketch: o.spec.sketch }, {
    planes: cam ? o.planesOf(cam as unknown as Instance) : undefined,
    camBox: box(cam),
    followerBox: box(fol),
  });
  if (!req.setup) return { error: req.error };
  const out = await camKinematics(o.asm, { op: "setup", setup: req.setup });
  const e = err(out);
  if (e) return { error: e };
  const relation = { id: o.id, name: o.name, kind: (out as { kind: unknown }).kind, mate_a: driver.id, mate_b: follower.id, reverse: false, suppressed: false };
  const asm = o.asm as { relations: unknown[] };
  const rep = await camKinematics({ ...asm, relations: [...asm.relations, relation] }, { op: "inspect", relation: o.id });
  return err(rep) ? { relation } : { relation, report: rep as CamReport };
}

export interface CamReadout {
  id: string;
  name: string;
  follower: string;
  rotating: boolean;
  stroke: number;
  rMin: number;
  rMax: number;
  /** Follower values at its lowest and highest. */
  low: number;
  high: number;
  error?: string;
}

/** Each cam's stroke and range, read when the relations or the saved pose change (not every drag frame). */
export function useCamReadouts(relations: { id: string; name: string; kind: { type: string }; mate_b?: string }[], asm: () => unknown, poseKey: string): CamReadout[] {
  const cams = relations.filter((r) => r.kind.type === "cam");
  const key = JSON.stringify(cams) + poseKey;
  const [out, setOut] = useState<CamReadout[]>([]);
  useEffect(() => {
    if (!cams.length) {
      setOut([]);
      return;
    }
    let alive = true;
    void Promise.all(cams.map(async (c): Promise<CamReadout> => {
      const rotating = (c.kind as { rotating?: boolean }).rotating === true;
      const base = { id: c.id, name: c.name, follower: c.mate_b ?? "", rotating };
      try {
        const rep = await camKinematics(asm(), { op: "inspect", relation: c.id });
        const e = err(rep);
        if (e) return { ...base, stroke: 0, rMin: 0, rMax: 0, low: 0, high: 0, error: e };
        const r = rep as CamReport;
        return { ...base, stroke: r.stroke, rMin: r.r_min, rMax: r.r_max, low: r.lowest[1], high: r.highest[1] };
      } catch (x) {
        return { ...base, stroke: 0, rMin: 0, rMax: 0, low: 0, high: 0, error: x instanceof Error ? x.message : String(x) };
      }
    })).then((list) => alive && setOut(list));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return out;
}

/** The Joints panel's cam rows: the stroke, and where the follower is now (it moves as the driver is dragged). */
export function CamReadouts({ cams, joints }: { cams: CamReadout[]; joints: JointView[] }) {
  if (!cams.length) return null;
  return (
    <div className="dt-poses dt-cams" aria-label={phrase("Cams")}>
      <div className="dt-poses-head"><h4 className="dt-poses-title">{phrase("Cams")}</h4></div>
      <ul className="list dt-list">
        {cams.map((c) => {
          const u = c.rotating ? "°" : " mm";
          const now = joints.find((j) => j.mate.id === c.follower)?.value;
          const lift = now == null ? null : (now - c.low) * (c.high >= c.low ? 1 : -1);
          return (
            <li key={c.id} className="dt-cam" data-cam={c.id} data-stroke={r2(c.stroke)} data-follower={now == null ? undefined : r2(now)}>
              <span className="ui-truncate dt-cam-name">{c.name}</span>
              {c.error ? (
                <span className="dt-cam-read">{c.error}</span>
              ) : (
                <span className="dt-cam-read">
                  {phrase("Stroke")} {r2(c.stroke)}{u} · follower {now == null ? "–" : `${r2(now)}${u}`}{lift == null ? "" : ` (lift ${r2(lift)}${u})`} · r {r2(c.rMin)}–{r2(c.rMax)} mm
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The kinds a joint made as built can be, about the second part's own axes. */
const AS_BUILT_KINDS = ["fastened", "revolute", "slider", "cylindrical", "ball", "planar"] as const;

/** "Joint as built": one submenu entry on two selected instances; each kind is one undoable step. */
export function asBuiltMenu(o: {
  a: Instance;
  b: Instance;
  disabled: string | null;
  newId: (prefix: string) => string;
  mates: Mate[];
  set: (ops: Op[]) => boolean;
  entry: (collection: string, id: string, value: unknown) => Op;
  done: (title: string, description: string) => void;
}): MenuItem {
  return {
    kind: "submenu",
    label: "Joint as built",
    icon: mateKindInfo("fastened").icon,
    items: AS_BUILT_KINDS.map((k) => ({
      label: k === "fastened" ? "Fastened where they are" : `${mateKindInfo(k).label} on ${o.b.name}'s Z`,
      icon: mateKindInfo(k).icon,
      ...(o.disabled ? { disabled: true, disabledReason: o.disabled } : {}),
      onSelect: () => {
        const [ca, cb] = asBuiltConnectors(o.a as unknown as AsmInstance, o.b as unknown as AsmInstance, [o.newId("c"), o.newId("c")]);
        const id = o.newId("m");
        const name = `${mateKindInfo(k).label} ${o.mates.length + 1}`;
        const mate = { id, kind: k, name, a: ca.id, b: cb.id, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false };
        if (o.set([o.entry("connectors", ca.id, ca), o.entry("connectors", cb.id, cb), o.entry("mates", id, mate)])) {
          o.done(`${name} as built`, `${o.a.name} to ${o.b.name}: nothing moved; the joint reads 0 here`);
        }
      },
    })),
  } as MenuItem;
}

/** A joint swept both ways with every other joint free, as find_joint_limits does (no clash check here). */
export async function usableRange(o: {
  collections: Collections;
  joint: JointView;
  transforms: Record<string, M16>;
  drive: (asm: unknown, drives: { mate: string; value: number }[]) => AssemblySolve;
}): Promise<string> {
  const d = assemblyData(o.collections);
  const j = o.joint, u = j.rotation ? "°" : " mm";
  const lo = j.min ?? j.value - (j.rotation ? 180 : 100), hi = j.max ?? j.value + (j.rotation ? 180 : 100);
  const res = await sweepJoint({
    d, mate: d.mates[j.mate.id], from: o.transforms, value: j.value, lo, hi, step: j.rotation ? 2 : 1,
    drive: o.drive, explain: (r) => camWhy({ cams: camKinematics }, d, r),
  });
  const jam = [res.up.jam, res.down.jam].filter(Boolean).sort((p, q) => Math.abs(p!.at - j.value) - Math.abs(q!.at - j.value))[0];
  return `Usable ${r2(res.down.reached)}${u} to ${r2(res.up.reached)}${u}${jam ? `; first jams at ${jam.at}${u} (${jam.instances.join(" and ")}): ${jam.reason}` : ", no jam in that range"}${res.timedOut ? " (stopped at 60 s)" : ""}`;
}
