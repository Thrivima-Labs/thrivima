// R7-J: the SO-101 leader and follower as two assemblies of one document, built only through MCP from the official
// SO-ARM100 part files (testdata/step/so101/, pinned in MANIFEST.json): import_file for each part file, then
// insert_instance, create_rigid_group, add_mate (as built, on each servo's horn axis) and edit_mate (the URDF's reading
// and limits). Where each part goes is tools/so101-placements.mjs's output (testdata/step/so101/placements.json).
//
// As a library: `buildSo101(mcp, opts)`; as a command: GC_URL=… GC_TOKEN=… node apps/web/e2e/lib/so101Build.mjs
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const SO101_DIR = process.env.SO101_PARTS_DIR ?? join(here, "../../../../testdata/step/so101");
/** The WaveShare plate was committed before (R6); it is the same file at the same commit. */
const fileOf = (name) => (name === "WaveShare_Mounting_Plate_SO101.step" ? join(SO101_DIR, "..", name) : join(SO101_DIR, name));

export const LEADER_TAB = "SO-101 Leader";
export const FOLLOWER_TAB = "SO-101 Follower";

export function placements() {
  return JSON.parse(readFileSync(join(SO101_DIR, "placements.json"), "utf8"));
}

/** Every file the build needs is there (a checkout without the parts skips instead of failing). */
export function partsPresent() {
  const p = placements();
  return [...new Set([...p.follower.parts, ...p.leader.parts].map((x) => x.file))].every((f) => existsSync(fileOf(f)));
}

/**
 * Builds both arms in a new document (or `doc`). `log(stage, data)` hears each stage. Returns the document id, the
 * two tabs' ids, the calls made and the seconds taken.
 */
export async function buildSo101(mcp, { name = "SO-101 leader and follower", doc: docId, log = () => {}, arms = ["follower", "leader"] } = {}) {
  const t0 = Date.now();
  const calls0 = mcp.stats.calls;
  const P = placements();
  const doc = docId ?? (await mcp.call("create_document", { name, template: "blank" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });

  // One Component per part file, imported once and shared by both arms.
  const files = [...new Set(arms.flatMap((a) => P[a].parts.map((p) => p.file)))];
  const studio = {};
  for (const file of files) {
    const r = await mcp.call("import_file", on({ path: fileOf(file), mode: "part" }));
    studio[file] = r.part_studios[0];
    log("import", { file, tab: studio[file], seconds: r.seconds });
  }

  const tabs = {};
  for (const arm of arms) {
    const spec = P[arm];
    const tabName = arm === "leader" ? LEADER_TAB : FOLLOWER_TAB;
    const tab = (await mcp.call("create_tab", on({ type: "assembly", name: tabName }))).tab.id;
    tabs[arm] = tab;
    const at = (a = {}) => on({ tab, ...a });
    // The base first: the first instance is the fixed one.
    for (const p of spec.parts) {
      await mcp.call("insert_instance", at({ part_studio: studio[p.file], name: p.name, transform: p.transform, fixed: p.link === "base" }));
    }
    log("instances", { arm, count: spec.parts.length });
    // Links: the parts of each, by the URDF's links.
    for (const link of spec.links) {
      const members = spec.parts.filter((p) => p.link === link).map((p) => p.name);
      if (members.length >= 2) await mcp.call("create_rigid_group", at({ instances: members, name: link }));
    }
    // Joints: on each servo's horn axis, as built (nothing moves), reading what LeRobot's URDF reads in this pose.
    for (const j of spec.joints) {
      await mcp.call("add_mate", at({
        kind: "revolute", name: j.name, as_built: true,
        a: { instance: j.parent, origin: j.origin, z_axis: j.z_axis, x_axis: j.x_axis, world: true },
        b: { instance: j.child },
      }));
      await mcp.call("edit_mate", at({ mate: j.name, angle: -j.reading_deg, limits: { min: j.limits_deg[0], max: j.limits_deg[1] } }));
    }
    log("joints", { arm, joints: spec.joints.map((j) => j.name) });
    // The STS3215_03a model is 0.85 mm taller across its two horns than the servo in SO101_Assembly.step, so each
    // link a servo turns presses into it at the horns: set those pairs aside (they turn about the same axis, so the
    // overlap is the same in every pose). Anything else that overlaps is reported.
    const clash = await mcp.call("check_interference", at());
    const hornPair = (x) => spec.joints.some((j) => (x.a === j.parent && x.b === j.child) || (x.a === j.child && x.b === j.parent));
    const horn = clash.interferences.filter(hornPair);
    if (horn.length) await mcp.call("ignore_interference", at({ pairs: horn.map((x) => [x.a, x.b]), note: "Servo horn seat: the STS3215_03a model is 0.85 mm taller across its horns than the servo the SO-101 parts were drawn around" }));
    tabs[`${arm}Clashes`] = { ignored: horn.map((x) => ({ a: x.a, b: x.b, volume_mm3: x.volume_mm3 })), other: clash.interferences.filter((x) => !hornPair(x)) };
    log("interference", tabs[`${arm}Clashes`]);
  }
  return { doc, tabs, studios: studio, calls: mcp.stats.calls - calls0, seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

/** The checks against the reference (placements.json `reference`): links, joint axes and the bounding box. */
export async function checkArm(mcp, doc, tab, arm, { reference = placements().reference } = {}) {
  const on = (a = {}) => ({ document_id: doc, tab, ...a });
  const asm = await mcp.call("get_assembly", on());
  const poses = await mcp.call("list_poses", on());
  const P = placements()[arm];
  // Joint axes: each mate's connector A in the world, against the STEP's horn axis (as lines: direction and distance).
  const conn = Object.fromEntries(asm.connectors.map((c) => [c.id, c]));
  const inst = Object.fromEntries(asm.instances.map((i) => [i.name, i]));
  const axes = [];
  for (const j of P.joints) {
    const m = asm.mates.find((x) => x.name === j.name);
    const ref = reference.horn_axes.find((h) => h.joint === j.name);
    const c = conn[m?.a ?? m?.connector_a] ?? null;
    axes.push({ joint: j.name, mate: m, connector: c, ref, instance: inst[j.parent] });
  }
  return { asm, poses, axes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { connectMcp } = await import("./mcp.mjs");
  const url = process.env.GC_URL ?? "http://127.0.0.1:8080/";
  const mcp = await connectMcp(url, process.env.GC_TOKEN);
  const r = await buildSo101(mcp, { log: (s, d) => console.log(s, JSON.stringify(d)) });
  console.log(JSON.stringify(r));
  await mcp.close();
}
