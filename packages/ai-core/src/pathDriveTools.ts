/**
 * MCP parity for path drives (the Assembly tab's "Conveyor belt" and "Chain on
 * rail"): create_path_drive, attach_to_path, set_phase and read_path_length.
 * They store what the app stores (one `path_drives` entity per drive, the
 * attached parts' poses on `instances`), so a drive an agent builds opens in
 * the app as it left it. Lengths, wrap angles and links come from the solver
 * (gc-assembly path.rs) when the host has it, else from pathDrive.ts.
 */
import { applyM, invRigid, mulM, rotateM, type AssemblyData, type AssemblySolve, type Instance, type M16, type Mate } from "./assembly";
import type { AsmToolContext, DriveOutcome } from "./assemblyTools";
import type { ToolDef, ToolResult } from "./engine";
import { pathSite } from "./library/pathSite";
import {
  closestS, CHAIN_PITCH, driverIndex, frameAt, normalizePathDrive, pathBomLine, resolvePath, rimOf, wrapDeg,
  type PathDrive, type PathDriveResult, type PathNode, type PathNodeKind, type Resolved,
} from "./pathDrive";
import { show, type JsonSchema } from "./schema";
import type { Op, Tab, Vec3 } from "./types";

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const num = (description: string, minimum?: number): JsonSchema => ({ type: "number", description, ...(minimum != null ? { minimum } : {}) });
const VEC: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const TAB: JsonSchema = str("Assembly tab: its id or name (default the only one)");
const DRIVE: JsonSchema = str("Path drive: its id or name (default the only one)");
const NODE_KINDS: PathNodeKind[] = ["pulley", "sprocket", "idler", "tensioner", "rail"];
const entry = (tab: string, collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab, collection, id, value });
const batch = (ops: Op[]): Op => (ops.length === 1 ? ops[0] : { op: "batch", ops });
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** The node's part name, else its id. */
export const nodeLabel = (d: AssemblyData, pd: PathDrive, i: number) => {
  const n = pd.nodes[i];
  return (n.instance && d.instances[n.instance]?.name) || n.id;
};

/** The revolute (or cylindrical) mate `instance` turns on. */
function turnsOn(d: AssemblyData, instance: string): Mate | undefined {
  return Object.values(d.mates).find((m) => !m.suppressed && (m.kind === "revolute" || m.kind === "cylindrical") && (d.connectors[m.a]?.instance === instance || d.connectors[m.b]?.instance === instance));
}

/** The drive resolved at the instances' poses (pathDrive.ts), or why not. */
export function resolveIn(d: AssemblyData, pd: PathDrive, transforms?: Record<string, M16>): Resolved | { error: string } {
  try {
    return resolvePath(pd, (id) => transforms?.[id] ?? d.instances[id]?.transform, (i) => nodeLabel(d, pd, i));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** What read_path_length and create_path_drive report about one drive. */
export function pathReport(d: AssemblyData, pd: PathDrive, res: PathDriveResult | undefined, local: Resolved | null): Record<string, unknown> {
  const di = driverIndex(pd);
  const length = res?.length ?? local?.path.length ?? 0;
  const links = res?.links ?? local?.links ?? null;
  const bom = local ? pathBomLine(pd, local) : null;
  const nodes = pd.nodes.map((n, i) => {
    const nr = res?.nodes[i];
    return {
      node: n.id, part: nodeLabel(d, pd, i), kind: n.kind,
      radius_mm: r3(nr?.radius ?? local?.radius[i] ?? 0),
      ...(n.teeth ? { teeth: n.teeth } : {}),
      wrap_deg: r3(nr?.wrap ?? (local ? wrapDeg(local, i) : 0)),
      ...(n.mate ? { joint: d.mates[n.mate]?.name ?? n.mate } : {}),
      ...(nr?.ratio != null ? { ratio: r3(nr.ratio) } : {}),
      ...(i === di ? { driving: true } : {}),
      ...(pd.tensioner === n.id ? { tensioner: true } : {}),
    };
  });
  const rd = di >= 0 ? res?.nodes[di]?.radius ?? local?.radius[di] : undefined;
  const warnings = res?.warnings ?? local?.warnings ?? [];
  return {
    id: pd.id, name: pd.name, kind: pd.kind, closed: pd.closed,
    length_mm: r3(length),
    path_length_mm: r3(res?.path_length ?? local?.pathLength ?? length),
    ...(pd.kind === "chain" ? { pitch_mm: pd.pitch, links, slack_mm: r3(res?.slack ?? local?.slack ?? 0), tensioner_travel_mm: r3(res?.tensioner_travel ?? local?.tensionerTravel ?? 0) } : { width_mm: pd.width, thickness_mm: pd.thickness }),
    ...(rd != null ? { belt_speed: { formula: "v = ω·r", driving_radius_mm: r3(rd), mm_per_driver_turn: r3(2 * Math.PI * rd), mm_s_at_1_rpm: r3((2 * Math.PI * rd) / 60) } } : {}),
    phase_mm: r3(res?.phase ?? pd.phase),
    nodes,
    attached: pd.attached.map((a) => d.instances[a.instance]?.name ?? a.instance),
    ...(bom ? { bom: bom.name } : {}),
    ...(res && res.status !== "satisfied" ? { status: res.status, ...(res.message ? { message: res.message } : {}) } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

export function pathDriveTools(ctx: AsmToolContext, hooks: { driveJoints(d: AssemblyData, targets: Record<string, number>): DriveOutcome }): ToolDef[] {
  const { host } = ctx;
  const drivesOf = (d: AssemblyData) => (d.path_drives ?? {}) as Record<string, PathDrive>;
  function pickDrive(d: AssemblyData, key: unknown): { pd?: PathDrive; error?: string } {
    const all = drivesOf(d);
    if (key == null) {
      const list = Object.values(all);
      if (list.length === 1) return { pd: normalizePathDrive(list[0]) };
      return { error: list.length ? `drive: name one of ${list.map((p) => p.name).join(", ")}` : "This assembly has no path drive yet; make one with create_path_drive." };
    }
    const { item, error } = ctx.byIdOrName(all, key, "path drive");
    return item ? { pd: normalizePathDrive(item) } : { error: error! };
  }
  const solved = (d: AssemblyData) => {
    const r = ctx.solve(d);
    return "error" in r ? null : r;
  };
  const resultOf = (r: AssemblySolve | null, id: string) => r?.path_drives?.find((x) => x.id === id);

  /** Item poses carried `delta` mm along the path by the TypeScript twin (a drive without a driving joint). */
  function carried(d: AssemblyData, pd: PathDrive, delta: number): Record<string, M16> {
    const at = resolveIn(d, pd);
    if ("error" in at) return {};
    const out: Record<string, M16> = {};
    for (const a of pd.attached) {
      const inst = d.instances[a.instance];
      if (!inst) continue;
      const p = inst.transform;
      const s = closestS(at.path, [(p[3] - at.plane.o[0]) * at.plane.u[0] + (p[7] - at.plane.o[1]) * at.plane.u[1] + (p[11] - at.plane.o[2]) * at.plane.u[2], (p[3] - at.plane.o[0]) * at.plane.v[0] + (p[7] - at.plane.o[1]) * at.plane.v[1] + (p[11] - at.plane.o[2]) * at.plane.v[2]]);
      out[inst.id] = mulM(frameAt(at, s + delta), mulM(invRigid(frameAt(at, s)), p));
    }
    return out;
  }

  const NODE: JsonSchema = obj({
    instance: str("The pulley, sprocket, idler, tensioner or rail part (instance id or name)"),
    joint: str("The joint it turns on (mate id or name); default the revolute its part turns on"),
    kind: { type: "string", enum: NODE_KINDS, description: "Default from the part: library pulleys, idlers, sprockets and extrusions (rails) are known; else pulley with a joint, idler without" },
    radius: num("Rim radius (mm); default from the library part or the part's size across its Z axis", 0),
    teeth: { type: "integer", minimum: 3, description: "Sprocket teeth (chains: pitch radius = teeth · pitch / 2π)" },
    side: { type: "string", enum: ["left", "right"], description: "Which side of the path the node sits on, looking along the travel; default outside the loop (set it for a node the belt wraps the other way, e.g. a back-side idler)" },
    center: { ...VEC, description: "Centre of the running section in the part's frame (mm); default from the library part or the part's box" },
    from: { ...VEC, description: "Rails without a part: the start of the straight run (assembly mm)" },
    to: { ...VEC, description: "Rails: the end of the straight run (assembly mm, or in the part's frame with instance)" },
    travel: { ...VEC, description: "Tensioner: the direction it moves to take up slack (assembly); default away from its neighbours" },
  });

  return [
    {
      name: "create_path_drive",
      description:
        "Make a conveyor belt (kind belt) or a chain on rails (kind chain) through two or more nodes in order: pulleys, sprockets, idlers, a tensioner and straight rail runs, closed (a loop) or open. The belt runs on the tangents between the nodes and wraps each; its length (belt) or whole links (chain: ceil(length / pitch), made even for roller chain, the tensioner moved to take up the slack) is computed, and a wrap under 120° on the driving pulley (90° on another) is warned about. Every node with a joint turns with the belt (ω·r the same at each), so driving one joint (set_joints, set_phase) turns the rest and carries attached parts. Library pulleys, idlers, sprockets (chainrings and cassette cogs by tooth count) and extrusions are recognised.",
      parameters: obj({
        tab: TAB,
        kind: { type: "string", enum: ["belt", "chain"], description: "belt (conveyor) or chain (roller chain on sprockets and rails)" },
        name: str("Name, e.g. \"Infeed conveyor\""),
        nodes: { type: "array", items: NODE, minItems: 1, description: "The route, in the direction of travel" },
        closed: { type: "boolean", description: "A loop (default) or an open run from the first node to the last" },
        width: num("Belt width or chain width (mm); default 30 for belts, 5 for chain", 0),
        thickness: num("Belt thickness (mm); default 2", 0),
        pitch: num(`Chain link pitch (mm); default ${CHAIN_PITCH} (½" bicycle and ISO 606 08B chain)`, 0.1),
        cleats: obj({ spacing: num("Spacing (mm)", 1), height: num("Height (mm)", 0) }, ["spacing", "height"]),
        tread: { type: "string", enum: ["flat", "ribbed", "chevron"], description: "Belt surface" },
        tensioner: str("The node (part name) that moves to take up a chain's slack"),
        driver: str("The driving node (part name); default the first node with a joint"),
        attach: { type: "array", items: { type: "string" }, description: "Parts to carry on the belt (they stay where they are, and travel with it)" },
      }, ["kind", "nodes"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const kind = args.kind === "chain" ? "chain" : "belt";
        const specs = (args.nodes ?? []) as Record<string, unknown>[];
        const doc = host.doc();
        const nodes: PathNode[] = [];
        const notes: string[] = [];
        for (const [k, s] of specs.entries()) {
          const at = `nodes[${k}]`;
          const id = `n${k + 1}`;
          if (s.instance == null) {
            if (!isVec(s.from) || !isVec(s.to)) return { ok: false, error: `${at}: give an instance, or from and to for a rail run` };
            nodes.push({ id, kind: "rail", center: s.from, end: s.to, radius: typeof s.radius === "number" ? s.radius : 0 });
            continue;
          }
          const { item: inst, error: e2 } = ctx.byIdOrName(d.instances, s.instance, "instance");
          if (!inst) return { ok: false, error: `${at}.instance: ${e2}` };
          const site = pathSite(doc, inst);
          let mate: Mate | undefined;
          if (s.joint != null) {
            const { item, error: e3 } = ctx.byIdOrName(d.mates, s.joint, "joint");
            if (!item) return { ok: false, error: `${at}.joint: ${e3}` };
            mate = item;
          } else mate = turnsOn(d, inst.id);
          let nkind: PathNodeKind = (NODE_KINDS as string[]).includes(String(s.kind)) ? (s.kind as PathNodeKind) : site?.kind ?? (mate ? (kind === "chain" ? "sprocket" : "pulley") : "idler");
          const tensioner = args.tensioner != null && [inst.id, inst.name].includes(String(args.tensioner));
          if (tensioner && s.kind == null) nkind = "tensioner";
          let radius = typeof s.radius === "number" ? s.radius : site?.radius;
          let center: Vec3 | undefined = isVec(s.center) ? s.center : site?.center;
          const teeth = typeof s.teeth === "number" ? Math.round(s.teeth) : site?.teeth;
          let end: Vec3 | undefined = isVec(s.to) ? s.to : site?.end;
          if (radius == null || center == null) {
            // Not a library part: its round face about its own Z axis gives the rim, its box the running section.
            const { body } = await ctx.partBody(inst);
            const b = body?.bbox;
            if (!b && radius == null && !(kind === "chain" && teeth)) return { ok: false, error: `${at}: ${inst.name} has no geometry to measure; give its radius` };
            if (b && nkind === "rail") {
              radius ??= Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2;
              center ??= [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]];
              end ??= [center[0], center[1], b.max[2]];
            } else if (b) {
              const rim = rimOf(body?.faces, b)!;
              radius ??= rim.radius;
              center ??= rim.center;
            }
            if (b) notes.push(`${inst.name}: radius ${r3(radius!)} mm from its geometry`);
          }
          if (kind === "chain" && (nkind === "sprocket") && !teeth) notes.push(`${inst.name} has no tooth count: its radius is used as the pitch radius`);
          nodes.push({
            id, kind: nkind, instance: inst.id, center: center ?? [0, 0, 0], radius: radius ?? 0,
            ...(mate && nkind !== "rail" ? { mate: mate.id } : {}),
            ...(teeth ? { teeth } : {}),
            ...(nkind === "rail" && end ? { end } : {}),
            ...(s.side === "left" || s.side === "right" ? { side: s.side } : {}),
            ...(isVec(s.travel) ? { travel: s.travel } : {}),
          });
        }
        const byPart = (key: unknown, what: string): { id?: string; error?: string } => {
          if (key == null) return {};
          const i = nodes.findIndex((n) => n.instance && (n.instance === key || d.instances[n.instance]?.name === key));
          return i >= 0 ? { id: nodes[i].id } : { error: `${what}: ${show(key)} is not one of the nodes` };
        };
        const tens = byPart(args.tensioner, "tensioner");
        const drv = byPart(args.driver, "driver");
        if (tens.error || drv.error) return { ok: false, error: (tens.error ?? drv.error)! };
        const attached: { instance: string }[] = [];
        for (const k of (args.attach ?? []) as unknown[]) {
          const { item, error: e4 } = ctx.byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: `attach: ${e4}` };
          attached.push({ instance: item.id });
        }
        // The path plane is square to the driving joint's axis (or the first node part's Z).
        const di = drv.id ? nodes.findIndex((n) => n.id === drv.id) : nodes.findIndex((n) => n.mate);
        const m = di >= 0 && nodes[di].mate ? d.mates[nodes[di].mate!] : undefined;
        const ca = m ? d.connectors[m.a] : undefined;
        const normal = ca && d.instances[ca.instance] ? rotateM(d.instances[ca.instance].transform, ca.z_axis) : undefined;
        const id = host.newId("pd");
        const names = Object.values(drivesOf(d)).map((p) => p.name);
        let name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : kind === "chain" ? "Chain" : "Conveyor belt";
        for (let n = 2; names.includes(name); n++) name = `${name.replace(/ \(\d+\)$/, "")} (${n})`;
        const pd: PathDrive = {
          id, name, kind, closed: args.closed !== false, nodes,
          pitch: typeof args.pitch === "number" ? args.pitch : CHAIN_PITCH,
          width: typeof args.width === "number" ? args.width : kind === "chain" ? 5 : 30,
          thickness: typeof args.thickness === "number" ? args.thickness : kind === "chain" ? 0 : 2,
          ...(args.cleats ? { cleats: args.cleats as PathDrive["cleats"] } : {}),
          ...(typeof args.tread === "string" ? { tread: args.tread as PathDrive["tread"] } : {}),
          ...(tens.id ? { tensioner: tens.id } : {}),
          ...(drv.id ? { driver: drv.id } : {}),
          phase: 0, attached,
          ...(normal ? { normal } : {}),
        };
        const local = resolveIn(d, pd);
        if ("error" in local) return { ok: false, error: `The path cannot be made: ${local.error}` };
        const d2: AssemblyData = { ...d, path_drives: { ...drivesOf(d), [id]: pd } };
        const r = solved(d2);
        const report = pathReport(d2, pd, resultOf(r, id), local);
        return ctx.commit(entry(tab.id, "path_drives", id, pd), `Added ${kind === "chain" ? "chain" : "conveyor belt"} ${name}`, { drive: report, ...(notes.length ? { notes } : {}) });
      },
    },
    {
      name: "attach_to_path",
      description:
        "Attach parts to a path drive so they travel with the belt (items on a conveyor), or detach them. Without at_mm a part stays where it is and keeps its offset from the belt; with at_mm it is placed that far along the path (0 = leaving the first node), sitting on the belt (offset [along, out, across] in mm moves it from there).",
      parameters: obj({
        tab: TAB, drive: DRIVE,
        instances: { type: "array", items: { type: "string" }, minItems: 1, description: "Parts: ids or names" },
        at_mm: num("Place them this far along the path (mm)"),
        spacing_mm: num("With at_mm: the next part this much further along", 0),
        offset: { ...VEC, description: "With at_mm: [along, out from the belt, across] (mm) from where it would sit on the belt" },
        detach: { type: "boolean", description: "Detach them instead (they stay where they are)" },
      }, ["instances"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { pd, error: e2 } = pickDrive(d, args.drive);
        if (!pd) return { ok: false, error: e2! };
        const insts: Instance[] = [];
        for (const k of args.instances as unknown[]) {
          const { item, error: e3 } = ctx.byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: `instances: ${e3}` };
          insts.push(item);
        }
        if (args.detach === true) {
          const gone = new Set(insts.map((i) => i.id));
          const next = { ...pd, attached: pd.attached.filter((a) => !gone.has(a.instance)) };
          return ctx.commit(entry(tab.id, "path_drives", pd.id, next), `Detached ${insts.map((i) => i.name).join(", ")} from ${pd.name}`, { attached: next.attached.map((a) => d.instances[a.instance]?.name ?? a.instance) });
        }
        const ops: Op[] = [];
        const placed: Record<string, unknown>[] = [];
        const warnings: string[] = [];
        const at = resolveIn(d, pd);
        if ("error" in at) return { ok: false, error: `${pd.name}: ${at.error}` };
        for (const [k, inst] of insts.entries()) {
          if (Object.values(d.mates).some((m) => !m.suppressed && (d.connectors[m.a]?.instance === inst.id || d.connectors[m.b]?.instance === inst.id))) {
            warnings.push(`${inst.name} is also mated: the path moves it, and its mates may then be off.`);
          }
          if (typeof args.at_mm !== "number") continue;
          const s = args.at_mm + k * (typeof args.spacing_mm === "number" ? args.spacing_mm : 0);
          const f = frameAt(at, s);
          const out: Vec3 = [f[1], f[5], f[9]];
          // Rest the part's lowest point (along the belt's outward normal) on the belt's surface.
          const { body } = await ctx.partBody(inst);
          let lift = 0;
          if (body?.bbox) {
            const b = body.bbox;
            let low = Infinity;
            for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) {
              const w = rotateM(inst.transform, [x, y, z]);
              low = Math.min(low, w[0] * out[0] + w[1] * out[1] + w[2] * out[2]);
            }
            lift = -low;
          }
          const off = isVec(args.offset) ? args.offset : [0, 0, 0];
          const o = applyM(f, [off[0], (pd.kind === "belt" ? pd.thickness / 2 : 0) + lift + off[1], off[2]]);
          const t = [...inst.transform];
          t[3] = o[0];
          t[7] = o[1];
          t[11] = o[2];
          ops.push(entry(tab.id, "instances", inst.id, { ...inst, transform: t }));
          placed.push({ instance: inst.name, at_mm: r3(at.path.closed ? ((s % at.path.length) + at.path.length) % at.path.length : s), position_mm: o.map(r3) });
        }
        const have = new Set(pd.attached.map((a) => a.instance));
        const next = { ...pd, attached: [...pd.attached, ...insts.filter((i) => !have.has(i.id)).map((i) => ({ instance: i.id, ...(isVec(args.offset) ? { offset: args.offset } : {}) }))] };
        ops.push(entry(tab.id, "path_drives", pd.id, next));
        return ctx.commit(batch(ops), `Attached ${insts.map((i) => i.name).join(", ")} to ${pd.name}`, {
          attached: next.attached.map((a) => d.instances[a.instance]?.name ?? a.instance),
          ...(placed.length ? { placed } : {}),
          ...(warnings.length ? { warnings } : {}),
        });
      },
    },
    {
      name: "set_phase",
      description:
        "Move a path drive's belt or chain: to phase_mm (the belt's travel, as read_path_length reports it) or by advance_mm. The driving joint turns by advance / r (and every coupled joint with it, ω·r the same at each); attached parts travel along the path with the belt, round the pulleys too. A drive without a driving joint just moves its pattern and parts. Saved as one change.",
      parameters: obj({ tab: TAB, drive: DRIVE, phase_mm: num("Where the belt should be (mm of travel)"), advance_mm: num("How far to move the belt (mm; negative runs it backwards)") }),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { pd, error: e2 } = pickDrive(d, args.drive);
        if (!pd) return { ok: false, error: e2! };
        const r0 = solved(d);
        const res0 = resultOf(r0, pd.id);
        const now = res0?.phase ?? pd.phase;
        const delta = typeof args.advance_mm === "number" ? args.advance_mm : typeof args.phase_mm === "number" ? args.phase_mm - now : NaN;
        if (!Number.isFinite(delta)) return { ok: false, error: "Give phase_mm or advance_mm" };
        const di = driverIndex(pd);
        const mate = di >= 0 ? pd.nodes[di].mate : undefined;
        const before = Object.fromEntries(pd.attached.map((a) => [a.instance, d.instances[a.instance]?.transform]));
        const movedBy = (after: Record<string, M16>) => pd.attached.map((a) => {
          const p = before[a.instance], q = after[a.instance] ?? p;
          return { part: d.instances[a.instance]?.name ?? a.instance, moved_mm: p && q ? r3(Math.hypot(q[3] - p[3], q[7] - p[7], q[11] - p[11])) : 0 };
        });
        if (mate && res0?.travel_per_rad && r0) {
          const deg = (delta / res0.travel_per_rad) * (180 / Math.PI);
          const from = r0.mates.find((x) => x.id === mate)?.values?.[0]?.value ?? 0;
          const o = hooks.driveJoints(d, { [mate]: from + deg });
          if (o.error || !o.result) return { ok: false, error: `${pd.name} cannot move: ${o.error ?? "no result"}` };
          const moved = ctx.movedOps(tab.id, d, o.result);
          return ctx.commit(batch(moved.ops.length ? moved.ops : [entry(tab.id, "path_drives", pd.id, pd)]), `${pd.name}: belt moved ${r3(delta)} mm`, {
            travel_mm: r3(delta), phase_mm: r3(now + delta), driving_joint: { joint: d.mates[mate]?.name ?? mate, from_deg: r3(from), to_deg: r3(from + deg) }, items: movedBy(o.result.transforms), steps: o.steps,
          });
        }
        const after = carried(d, pd, delta);
        const ops: Op[] = [entry(tab.id, "path_drives", pd.id, { ...pd, phase: pd.phase + delta }), ...Object.entries(after).map(([id, t]) => entry(tab.id, "instances", id, { ...d.instances[id], transform: t }))];
        return ctx.commit(batch(ops), `${pd.name}: belt moved ${r3(delta)} mm`, { travel_mm: r3(delta), phase_mm: r3(now + delta), items: movedBy(after), note: "No node has a joint: the belt's pattern and parts moved, nothing turned." });
      },
    },
    {
      name: "read_path_length",
      description: "A path drive's numbers: belt or chain length, the route as placed, whole links and the slack the tensioner takes (chains), each node's radius, wrap angle and joint ratio, the belt speed per turn of the driving joint (v = ω·r), the phase, the attached parts, the BOM line and any warnings (wrap under 120° on the driving pulley).",
      parameters: obj({ tab: TAB, drive: str("Path drive id or name; default every drive") }),
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const list = args.drive == null ? Object.values(drivesOf(d)).map(normalizePathDrive) : [pickDrive(d, args.drive)].map((x) => x.pd).filter((x): x is PathDrive => !!x);
        if (!list.length) return { ok: false, error: args.drive == null ? "This assembly has no path drive yet." : pickDrive(d, args.drive).error! };
        const r = solved(d);
        const drives = list.map((pd) => {
          const local = resolveIn(d, pd);
          return pathReport(d, pd, resultOf(r, pd.id), "error" in local ? null : local);
        });
        return { ok: true, tab: { id: tab.id, name: (tab as Tab).name }, drives } as ToolResult;
      },
    },
  ];
}
