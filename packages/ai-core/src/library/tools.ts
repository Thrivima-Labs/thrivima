/**
 * Agent tools for the standard parts library: `list_standard_parts` and
 * `insert_standard_part`. Hosts (the MCP server, the in-app assistant) give a
 * small `LibraryToolHost`; the planning is the same as the app's browser.
 */
import type { ToolDef, ToolResult } from "../engine";
import type { JsonSchema } from "../schema";
import type { Document, Op } from "../types";
import { allPicks, customPick, familyById, LIBRARY, resolveItem, searchLibrary } from "./catalog";
import type { M16 } from "./fasteners";
import { configurationOf, instanceName, libraryMeta, planAssemblyInsert, planStudioInsert, type BomProcurementMeta, type PlanContext } from "./plan";
import type { LibraryPick } from "./types";

export interface LibraryToolHost {
  doc(): Document;
  /** The tab the agent works in, when it has one (the assistant's Component). */
  currentTab?(): string | null;
  newId(prefix: string): string;
  between(a: string | null, b: string | null): string;
  /** Applies one op as one undoable change; `extra` comes back in the tool's result (a rebuild check, a seq). */
  apply(op: Op, label: string, touched: { tab: string; configuration: string | null }): Promise<{ ok: true; extra?: Record<string, unknown> } | { ok: false; error: string }>;
  readOnlyReason?(): string | null;
  /** Why solids cannot be built here (local mode), or null. */
  kernelReason?(): string | null;
  /**
   * A connector on an assembly instance's face or edge (the shared resolver, connectorAttach.ts): its frame in
   * the part's coordinates with the recipe it keeps, and in the assembly. For `onto` placement.
   */
  connectorOn?(assemblyTab: string, instance: string, ref: string, flip: boolean): Promise<{ instance: string; name: string; connector: { origin: number[]; x_axis: number[]; z_axis: number[]; ref: string; attach: Record<string, unknown> }; world: M16 } | { error: string }>;
}

const rowMajor = (x: readonly number[], z: readonly number[], at: readonly number[]): M16 => {
  const zl = Math.hypot(z[0], z[1], z[2]) || 1;
  const zz = [z[0] / zl, z[1] / zl, z[2] / zl];
  const d = x[0] * zz[0] + x[1] * zz[1] + x[2] * zz[2];
  let xx = [x[0] - zz[0] * d, x[1] - zz[1] * d, x[2] - zz[2] * d];
  const xl = Math.hypot(xx[0], xx[1], xx[2]);
  xx = xl < 1e-9 ? (Math.abs(zz[2]) < 0.9 ? [zz[1], -zz[0], 0] : [1, 0, 0]) : [xx[0] / xl, xx[1] / xl, xx[2] / xl];
  const n = Math.hypot(xx[0], xx[1], xx[2]) || 1;
  xx = xx.map((v) => v / n);
  const yy = [zz[1] * xx[2] - zz[2] * xx[1], zz[2] * xx[0] - zz[0] * xx[2], zz[0] * xx[1] - zz[1] * xx[0]];
  return [xx[0], yy[0], zz[0], at[0], xx[1], yy[1], zz[1], at[1], xx[2], yy[2], zz[2], at[2], 0, 0, 0, 1];
};
const mul = (a: M16, b: M16): M16 => {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};
const rotZ = (deg: number): M16 => {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
const rotAbout = (axis: readonly number[], deg: number): M16 => {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const [x, y, z] = [axis[0] / l, axis[1] / l, axis[2] / l];
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0, 0, 0, 0, 1];
};
const invRigid = (m: M16): M16 => {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
};
const AXES: Record<string, number[]> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

const str = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", minLength: 1, description, ...extra });

function familyRow(f: (typeof LIBRARY)[number]) {
  const picks = allPicks(f);
  return {
    family: f.id, name: f.name, category: f.category, ...(f.standard ? { standard: f.standard } : {}), summary: f.summary,
    pickers: f.pickers, configurations: picks.length, examples: picks.slice(0, 6).map((p) => p.item.config),
    ...(f.custom ? { custom: { label: f.custom.label, fields: f.custom.fields.map((x) => ({ key: x.key, label: x.label, unit: x.unit, default: x.default, ...(x.options ? { options: x.options } : {}) })) } } : {}),
    frame: f.frame,
  };
}

/** Which tab an insert goes to: a named tab, else the assembly (if there is exactly one or the agent is in one), else the agent's Component. */
function targetTab(doc: Document, target: string, tab: string | undefined, current: string | null): { id?: string; error?: string } {
  const tabs = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
  if (tab) {
    const t = tabs.find((x) => x.id === tab || x.name.toLowerCase() === tab.toLowerCase());
    if (!t) return { error: `No tab ${JSON.stringify(tab)}. Tabs: ${tabs.map((x) => `${x.name} (${x.kind.type})`).join(", ")}.` };
    if (target === "assembly" && t.kind.type !== "assembly") return { error: `${t.name} is a ${t.kind.type.replace("_", " ")}, not an assembly.` };
    if (target === "part_studio" && t.kind.type !== "part_studio") return { error: `${t.name} is a ${t.kind.type.replace("_", " ")}, not a Component.` };
    return { id: t.id };
  }
  const kind = target === "part_studio" ? "part_studio" : "assembly";
  const cur = current ? doc.tabs[current] : undefined;
  if (cur?.kind.type === kind) return { id: cur.id };
  // Library Components hold the library's own recipes: never a place to model in.
  const of = tabs.filter((t) => t.kind.type === kind && !libraryMeta(doc, t.id));
  if (of.length === 1) return { id: of[0].id };
  if (!of.length) return { error: kind === "assembly" ? "This document has no assembly: insert with target part_studio, or add an Assembly tab first." : "This document has no Component." };
  return { error: `This document has ${of.length} ${kind === "assembly" ? "assemblies" : "Components"}: name one with tab (${of.map((t) => t.name).join(", ")}).` };
}

export function libraryTools(host: LibraryToolHost): ToolDef[] {
  return [
    {
      name: "list_standard_parts",
      description:
        "Browse the standard parts library: NEMA stepper motors, servos (Feetech STS3215, MG996R, SG90), ball and linear bearings, ISO screws, nuts, washers and heat-set inserts, GT2 pulleys, idlers and belts, spur gears, couplers, shafts and 2020/2040 extrusions. Without family, lists the families (optionally filtered by query or category); with family, lists its configurations (filter them with query). Then call insert_standard_part.",
      parameters: {
        type: "object", additionalProperties: false, required: [],
        properties: {
          query: str('Words to match, e.g. "nema 17", "608", "M3x10"'),
          family: str("A family id from the first call, e.g. iso4762"),
          category: { type: "string", enum: ["motors", "bearings", "fasteners", "motion", "structure"], description: "Only this category" },
        },
      },
      async run(args): Promise<ToolResult> {
        const q = typeof args.query === "string" ? args.query : "";
        if (typeof args.family === "string") {
          const f = familyById(args.family);
          if (!f) return { ok: false, error: `There is no family ${JSON.stringify(args.family)}. Families: ${LIBRARY.map((x) => x.id).join(", ")}.` };
          const words = q.toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
          const picks = allPicks(f).filter((p) => {
            const hay = `${p.item.config} ${p.item.designation} ${Object.values(p.item.choice).join(" ")}`.toLowerCase().replace(/×/g, "x");
            return words.every((w) => hay.includes(w));
          });
          return {
            ok: true, ...familyRow(f), source: f.source,
            items: picks.slice(0, 150).map((p) => ({ config: p.item.config, designation: p.item.designation, ...p.item.choice })),
            ...(picks.length > 150 ? { note: `${picks.length - 150} more: narrow with query.` } : {}),
          };
        }
        const fams = searchLibrary(q, typeof args.category === "string" ? args.category : null);
        return { ok: true, families: fams.map(familyRow), ...(fams.length ? {} : { note: "Nothing matched: try fewer words, or no query to see every family." }) };
      },
    },
    {
      name: "insert_standard_part",
      description:
        "Insert a standard part (see list_standard_parts) as exact, parametric geometry. target assembly (default when the document has an assembly): the part's library Component is created or reused (the same part and size is never made twice, so the BOM counts it) and count instances are placed at position, spaced along +X. target part_studio: the recipe is added as features making a new part at the origin. One undoable change. Library parts are flagged as purchased hardware with their standard designation in the BOM.",
      mutates: true,
      parameters: {
        type: "object", additionalProperties: false, required: ["family"],
        properties: {
          family: str("Family id, e.g. nema-stepper, ball-bearing, iso4762, gt2-pulley"),
          config: str('Configuration or designation: "NEMA 17 48 mm", "608", "M3x10", "20T 5mm bore". Default: the family\'s usual size'),
          custom: { type: "object", description: 'Custom size for families that have one (list_standard_parts shows the fields), e.g. a belt {"teeth1": 20, "teeth2": 60, "centre": 120} or a shaft {"d": 8, "length": 275}', additionalProperties: { type: "number" } },
          target: { type: "string", enum: ["assembly", "part_studio"], description: "Where it goes (default: assembly when there is one, else part_studio)" },
          tab: str("The assembly or Component tab, by id or name, when there are several"),
          count: { type: "integer", minimum: 1, maximum: 50, description: "Assembly: how many instances (default 1)" },
          position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: where the first instance's origin goes, mm (default 0, 0, 0). Its frame is the family's (list_standard_parts shows it)" },
          spacing: { type: "number", description: "Assembly: distance between copies along +X, mm (default 40)" },
          name: str("Assembly: instance name (copies numbered); default the designation"),
          positions: { type: "array", minItems: 1, maxItems: 50, items: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, description: "Assembly: one copy at each of these points (instead of count, position and spacing), all with the same orientation" },
          rotate: { type: "array", items: { type: "object", properties: { axis: { type: ["string", "array"], description: '"x", "y", "z" or [x, y, z]' }, deg: { type: "number" } }, required: ["axis", "deg"], additionalProperties: false }, description: "Assembly: turn the part about world axes through its origin, in order" },
          x_axis: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: world direction of the part's X axis (with z_axis)" },
          z_axis: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: world direction of the part's Z axis (its frame's Z: a screw's shank points down −Z)" },
          transform: { type: "array", items: { type: "number" }, minItems: 16, maxItems: 16, description: "Assembly: the whole pose, row-major 4×4" },
          vendor: str('Optional supplier/vendor name stamped onto the BOM, e.g. "Robocraze", "Sharvi Electronics"'),
          sku: str("Optional vendor SKU or MPN stamped onto the BOM part_number column"),
          unit_price: { type: "number", minimum: 0, description: "Optional unit price stamped onto the BOM cost column" },
          currency: str('Optional currency code for unit_price, e.g. "INR", "USD"'),
          vendor_url: str("Optional supplier product URL for BOM traceability"),
          onto: {
            type: "object", additionalProperties: false, required: ["instance", "ref"],
            properties: {
              instance: { type: "string", minLength: 1, description: "Instance id or name" },
              ref: { type: "string", minLength: 1, description: 'A face or edge of its part ("face:…", "edge:…"): a planar face\'s centre and outward normal, a hole or circular edge\'s axis' },
              flip: { type: "boolean", description: "Reverse the connector's Z" },
              angle: { type: "number", description: "Turn about the connector's Z, degrees" },
              offset: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Move along the connector's X, Y, Z, mm" },
            },
            description: "Assembly: put the part's frame on a connector made on that face or edge (count 1)",
          },
          fasten: { type: "boolean", description: "With onto: also add a fastened mate, so the part follows that instance (default true)" },
        },
      },
      async run(args): Promise<ToolResult> {
        const doc = host.doc();
        let pick: LibraryPick;
        let note: string | undefined;
        if (args.custom && typeof args.custom === "object") {
          const f = familyById(String(args.family));
          if (!f) return { ok: false, error: `There is no family ${JSON.stringify(args.family)}.` };
          if (!f.custom) return { ok: false, error: `${f.name} has no custom sizes; pick a config instead.` };
          try {
            ({ pick, note } = customPick(f, args.custom as Record<string, number>));
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        } else {
          const r = resolveItem(String(args.family), typeof args.config === "string" ? args.config : null);
          if (!r.pick) return { ok: false, error: r.error! };
          pick = r.pick;
        }
        const hasAssembly = Object.values(doc.tabs).some((t) => t.kind.type === "assembly");
        const target = typeof args.target === "string" ? args.target : hasAssembly ? "assembly" : "part_studio";
        const kernel = host.kernelReason?.();
        if (kernel) return { ok: false, error: `Library parts are solids, which need the geometry kernel: ${kernel}` };
        const t = targetTab(doc, target, typeof args.tab === "string" ? args.tab : undefined, host.currentTab?.() ?? null);
        if (!t.id) return { ok: false, error: t.error! };
        const ctx: PlanContext = { doc, newId: host.newId, between: host.between };
        if (target === "assembly") {
          const pts = Array.isArray(args.positions) ? (args.positions as number[][]) : null;
          const n = pts ? pts.length : typeof args.count === "number" ? args.count : 1;
          const at = Array.isArray(args.position) ? (args.position as number[]) : [0, 0, 0];
          const gap = typeof args.spacing === "number" ? args.spacing : 40;
          // The orientation: a whole transform, axes, or rotations about world axes (R5F-06).
          let base: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
          if (Array.isArray(args.transform)) base = [...(args.transform as number[])];
          else if (Array.isArray(args.z_axis) || Array.isArray(args.x_axis)) {
            const z = (args.z_axis as number[] | undefined) ?? [0, 0, 1];
            const x = (args.x_axis as number[] | undefined) ?? (Math.abs(z[2]) < 0.9 ? [z[1], -z[0], 0].map((v) => -v) : [1, 0, 0]);
            base = rowMajor(x, z, [0, 0, 0]);
          }
          for (const r of (args.rotate ?? []) as { axis: string | number[]; deg: number }[]) {
            const axis = typeof r.axis === "string" ? AXES[r.axis.toLowerCase().replace(/^[+-]/, "")] : r.axis;
            if (!axis) return { ok: false, error: `rotate: axis ${JSON.stringify(r.axis)} is not x, y, z or [x, y, z]` };
            base = mul(rotAbout(axis, r.deg), base);
          }
          let transforms: M16[] = Array.from({ length: n }, (_, i) => {
            const m = [...base];
            if (pts) {
              m[3] = pts[i][0];
              m[7] = pts[i][1];
              m[11] = pts[i][2];
            } else if (!Array.isArray(args.transform) || Array.isArray(args.position)) {
              m[3] = at[0] + i * gap;
              m[7] = at[1];
              m[11] = at[2];
            } else m[3] += i * gap;
            return m;
          });
          // Onto a connector: the part's frame on the face or edge's connector, optionally fastened to it.
          let onto: Awaited<ReturnType<NonNullable<LibraryToolHost["connectorOn"]>>> | null = null;
          let local: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
          const o = args.onto as { instance: string; ref: string; flip?: boolean; angle?: number; offset?: number[] } | undefined;
          if (o) {
            if (n !== 1) return { ok: false, error: "onto places one part: leave count at 1." };
            if (!host.connectorOn) return { ok: false, error: "onto needs the parts' geometry, which is not available here." };
            onto = await host.connectorOn(t.id, o.instance, o.ref, o.flip === true);
            if ("error" in onto) return { ok: false, error: `onto: ${onto.error}` };
            const off = o.offset ?? [0, 0, 0];
            local = mul([1, 0, 0, off[0], 0, 1, 0, off[1], 0, 0, 1, off[2], 0, 0, 0, 1], rotZ(o.angle ?? 0));
            transforms = [mul(onto.world, local)];
          }
          const bomMeta: BomProcurementMeta | undefined =
            args.vendor || args.sku || typeof args.unit_price === "number" || args.vendor_url
              ? {
                  ...(typeof args.vendor === "string" && args.vendor.trim() ? { vendor: args.vendor.trim() } : {}),
                  ...(typeof args.sku === "string" && args.sku.trim() ? { part_number: args.sku.trim() } : {}),
                  ...(typeof args.unit_price === "number" && Number.isFinite(args.unit_price) ? { cost: args.unit_price } : {}),
                  ...(typeof args.currency === "string" && args.currency.trim() ? { currency: args.currency.trim() } : {}),
                  ...(typeof args.vendor_url === "string" && args.vendor_url.trim() ? { vendor_url: args.vendor_url.trim() } : {}),
                }
              : undefined;
          const plan = planAssemblyInsert(ctx, t.id, pick, transforms, bomMeta);
          if (typeof args.name === "string" && args.name.trim()) {
            const taken = Object.values(((doc.tabs[t.id].kind as { collections?: Record<string, Record<string, { name: string }>> }).collections?.instances ?? {})).map((i) => i.name);
            for (const inst of plan.instances) {
              inst.name = instanceName((args.name as string).trim(), taken);
              taken.push(inst.name);
              const op = plan.ops.find((o) => o.op === "set_entry" && o.collection === "instances" && o.id === inst.id) as { value: { name: string } } | undefined;
              if (op) op.value = { ...op.value, name: inst.name };
            }
          }
          const label = `Inserted ${n > 1 ? `${n}× ` : ""}${pick.item.designation}${onto && !("error" in onto) ? ` on ${onto.name}` : ""}`;
          const ops = [...plan.ops];
          if (onto && !("error" in onto) && args.fasten !== false) {
            // A fastened mate between the connector on the part and the library part's own frame (moved back by the
            // offset and turn), so the solver keeps it exactly where it was put and it follows the part.
            const tab = t.id, ca = host.newId("c"), cb = host.newId("c"), m = host.newId("m");
            const inv = invRigid(local);
            const cbFrame = { origin: [inv[3], inv[7], inv[11]], x_axis: [inv[0], inv[4], inv[8]], z_axis: [inv[2], inv[6], inv[10]] };
            const mates = Object.keys(((doc.tabs[tab]?.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.mates) ?? {}).length;
            ops.push(
              { op: "set_entry", tab, collection: "connectors", id: ca, value: { id: ca, instance: onto.instance, ...onto.connector } },
              { op: "set_entry", tab, collection: "connectors", id: cb, value: { id: cb, instance: plan.instances[0].id, ...cbFrame } },
              { op: "set_entry", tab, collection: "mates", id: m, value: { id: m, name: `Fastened ${mates + 1}`, kind: "fastened", a: ca, b: cb, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } },
            );
          }
          const out = await host.apply({ op: "batch", ops }, label, { tab: plan.tabId, configuration: plan.configuration });
          if (!out.ok) return { ok: false, error: out.error };
          return {
            ok: true, summary: label, ...(note ? { note } : {}),
            designation: pick.item.designation, family: pick.family.id, configuration: plan.configuration,
            library_tab: { id: plan.tabId, name: doc.tabs[plan.tabId]?.name ?? pick.variant.tabName, created: plan.createdTab, added_configuration: plan.addedConfiguration },
            part: plan.partId, assembly: { id: t.id, name: doc.tabs[t.id].name }, instances: plan.instances.map((i, k) => ({ id: i.id, name: i.name, position_mm: [transforms[k][3], transforms[k][7], transforms[k][11]].map((v) => Math.round(v * 1e6) / 1e6) })),
            ...(onto && !("error" in onto) ? { onto: { instance: onto.name, ref: (args.onto as { ref: string }).ref, fastened: args.fasten !== false } } : {}),
            frame: pick.family.frame, ...(out.extra ?? {}),
          };
        }
        const plan = planStudioInsert(ctx, t.id, pick);
        const label = `Added ${pick.item.designation}`;
        const out = await host.apply({ op: "batch", ops: plan.ops }, label, { tab: t.id, configuration: null });
        if (!out.ok) return { ok: false, error: out.error };
        return {
          ok: true, summary: label, ...(note ? { note } : {}), designation: pick.item.designation, family: pick.family.id,
          part_studio: { id: t.id, name: doc.tabs[t.id].name }, part: plan.partId, features: plan.features.map((f) => ({ id: f.id, name: f.name, kind: f.kind })),
          frame: pick.family.frame, configuration_note: configurationOf(pick.item) ? "Values are written into the features; edit them in each feature's dialog." : undefined, ...(out.extra ?? {}),
        };
      },
    },
  ];
}
