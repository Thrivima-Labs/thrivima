/**
 * Electronics over MCP (docs/electronics.md): import a PCB into an assembly,
 * generate an enclosure around it, list its connector apertures, check it,
 * and export a panel as DXF with a cut list. The geometry is the server's
 * (`POST …/branches/{b}/electronics`, crate gc-electronics); these tools are
 * the same operations the Assembly tab's Enclosure panel runs.
 *
 * Conventions, as the other tools:
 * - arguments are validated against the schema before anything runs, and
 *   unknown arguments are refused;
 * - a change that does not rebuild is refused with the kernel's message and
 *   nothing is saved; a successful one is a single undoable change;
 * - `dry_run: true` does everything except save: the same validation and
 *   rebuild, and the same answer, with `applied: false`. The read-only tools
 *   (list_boards, list_apertures, check_enclosure, export_panel_dxf) never
 *   change the model.
 */
import { readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { resolveAttach, type Document, type JsonSchema, type ToolDef } from "@graphicad/ai-core";
import { toRegenView } from "./host";
import { localPath } from "./localFiles";
import { RestError, type Rest } from "./rest";

const DOC: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
};
const BOARD: JsonSchema = { type: "string", minLength: 1, description: "Board id or name (list_boards); the only board when there is one" };
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const num = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "number", description, ...extra });
const DRY: JsonSchema = { type: "boolean", description: "Check everything (the same validation and rebuild) and report what would happen, but save nothing" };

/** The enclosure's parameters, as arguments. Lengths in mm. */
const PARAM_PROPS: Record<string, JsonSchema> = {
  wall: num("Wall thickness (default 2)", { minimum: 0.8, maximum: 10 }),
  floor: num("Base floor thickness (default 2)", { minimum: 0.8, maximum: 10 }),
  lid_thickness: num("Lid plate thickness (default 2)", { minimum: 0.8, maximum: 10 }),
  clearance: num("Gap between the board's edge and the inside of the wall (default 1)", { minimum: 0, maximum: 20 }),
  clearance_above: num("Gap between the tallest component and the lid's underside (default 2)", { minimum: 0, maximum: 50 }),
  standoff_height: num("Floor to the board's underside (default 4)", { minimum: 1, maximum: 30 }),
  standoff_diameter: num("Standoff outer diameter (default 6)", { minimum: 2, maximum: 20 }),
  pilot_diameter: num("Pilot hole in the standoff for a self-tapping screw (default 2.5, for M3)", { minimum: 1, maximum: 10 }),
  pilot_depth: num("Pilot hole depth (default 6; kept clear of the floor's underside)", { minimum: 1, maximum: 30 }),
  screw_clearance: num("Clearance hole through the lid's screw boss (default 3.4, for M3)", { minimum: 1, maximum: 12 }),
  boss_diameter: num("Lid screw boss outer diameter (default 7)", { minimum: 3, maximum: 24 }),
  lip_height: num("Lid lip height (default 2)", { minimum: 0.5, maximum: 15 }),
  lip_thickness: num("Lid lip thickness (default 1)", { minimum: 0.6, maximum: 5 }),
  lip_clearance: num("Fit gap between the lip and the wall (default 0.2)", { minimum: 0, maximum: 2 }),
  round_corners: { type: "boolean", description: "Round the outside corners (default false: mitred, so a rectangular board stays four lines)" },
  aperture_clearance: num("Added to a connector's size on each side to size its opening (default 0.4)", { minimum: 0, maximum: 3 }),
  vents: {
    type: "object",
    description: "Vent slots through the lid, centred; slots that would reach the lip or a screw boss are left out and reported",
    properties: {
      count: { type: "integer", minimum: 1, maximum: 60 },
      slot_width: num("mm", { minimum: 0.8 }),
      slot_length: num("mm", { minimum: 2 }),
      pitch: num("Centre to centre, mm"),
      along_x: { type: "boolean", description: "Slots run along x (default true)" },
    },
    additionalProperties: false,
  },
  cable_passes: {
    type: "array",
    description: "Round cable pass-throughs in a wall, in addition to the connector openings",
    items: obj({ id: { type: "string", minLength: 1 }, edge: { type: "string", enum: ["north", "south", "east", "west"] }, position: num("Centre along the edge, a coordinate of the board frame"), diameter: num("mm", { minimum: 1, maximum: 40 }), z: num("Centre above the board's top surface (default 3)") }, ["id", "edge", "position", "diameter"]),
  },
  tab_id: { type: "string", pattern: "^[A-Za-z0-9_-]+$", description: "Component the enclosure is built in (default \"enclosure\"); an existing one with this id is replaced" },
  tab_name: { type: "string", minLength: 1, description: "Its name (default Enclosure)" },
};

const MOUNT_PROPS: Record<string, JsonSchema> = {
  mount_face: obj(
    { instance: { type: "string", minLength: 1, description: "Instance id or name the face belongs to" }, face: { type: "string", minLength: 1, description: "Face ref, e.g. \"face:F1.end\" (find_faces)" } },
    ["instance", "face"],
  ),
  position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Where the board's anchor goes, mm [x, y, z]" },
  rotation_z: num("Turn about z, degrees (with position)"),
  origin: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "A point on the face the board sits on (with normal)" },
  normal: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "The face's outward normal (with origin)" },
  x_axis: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Direction the board's x axis points, projected onto the face" },
  offset: num("Gap between the face and the board's underside, mm (default 0)"),
  flip: { type: "boolean", description: "The board hangs from the face (top towards it) instead of standing on it" },
  anchor: { type: "string", enum: ["origin", "center"], description: "Which board point goes on position/origin: its frame's origin (default) or its centre" },
};

const PARAM_KEYS = Object.keys(PARAM_PROPS);

function failure(e: unknown): { ok: false; error: string } {
  if (e instanceof RestError) {
    // "POST /documents/… failed (400): message." → the server's message.
    const m = /failed \(\d+\): (.*)\.$/s.exec(e.message);
    return { ok: false, error: m ? m[1] : e.message };
  }
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

export function electronicsMcpTools(rest: Rest, allTools: () => ToolDef[]): ToolDef[] {
  const target = async (args: Record<string, unknown>) => {
    const info = await rest.document(String(args.document_id));
    return { id: info.id, branch: typeof args.branch === "string" ? args.branch : info.default_branch ?? "main", role: info.role };
  };
  type Answer = { ok: boolean; [k: string]: unknown };
  const post = (t: { id: string; branch: string }, body: Record<string, unknown>) =>
    rest.request<Answer>("POST", `/documents/${t.id}/branches/${encodeURIComponent(t.branch)}/electronics`, body);
  const paramsOf = (args: Record<string, unknown>) => {
    const p: Record<string, unknown> = {};
    for (const k of PARAM_KEYS) if (args[k] !== undefined) p[k] = args[k];
    return Object.keys(p).length ? p : undefined;
  };

  /** A local file uploaded to the document's file store (the same bytes give the same hash). */
  const upload = async (doc: string, path: string, kinds: RegExp, what: string) => {
    const p = localPath(path);
    if (!kinds.test(p)) throw new Error(`${basename(p)} is not ${what}`);
    const st = statSync(p);
    if (!st.isFile()) throw new Error(`${p} is not a file`);
    const up = await rest.uploadBlob(doc, basename(p), new Uint8Array(readFileSync(p)));
    return { hash: up.hash, name: basename(p) };
  };

  /** A face of an instance as a world frame: where the board can sit on it. */
  const faceMount = async (t: { id: string; branch: string }, instance: string, ref: string) => {
    const head = await rest.head(t.id, t.branch);
    const doc: Document = head.doc;
    let found: { id: string; name: string; transform: number[]; source: { tab: string; part: string; configuration?: string | null } } | undefined;
    for (const tab of Object.values(doc.tabs)) {
      if (tab.kind.type !== "assembly") continue;
      const insts = Object.values(((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.instances ?? {}) as Record<string, NonNullable<typeof found>>);
      found = insts.find((i) => i.id === instance) ?? insts.find((i) => i.name.toLowerCase() === instance.toLowerCase());
      if (found) break;
    }
    if (!found) throw new Error(`mount_face.instance: no instance ${JSON.stringify(instance)} in this document's assemblies (get_assembly lists them)`);
    const regen = toRegenView(await rest.regenerate(t.id, t.branch, found.source.tab, found.source.configuration ? { configuration: found.source.configuration } : {}));
    const body = regen?.bodies.find((b) => b.id === found!.source.part);
    if (!body) throw new Error(`${found.name}'s part is not rebuilt (no geometry kernel, or the part is gone)`);
    const r = resolveAttach({ origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1], attach: { ref } }, body);
    if (r.state !== "ok") throw new Error(`mount_face.face: ${found.name} has no face ${JSON.stringify(ref)} the board can sit on (find_faces lists them)`);
    const m = found.transform;
    const pt = (v: number[]) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[3], m[4] * v[0] + m[5] * v[1] + m[6] * v[2] + m[7], m[8] * v[0] + m[9] * v[1] + m[10] * v[2] + m[11]];
    const dir = (v: number[]) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[4] * v[0] + m[5] * v[1] + m[6] * v[2], m[8] * v[0] + m[9] * v[1] + m[10] * v[2]];
    return { origin: pt(r.frame.origin), normal: dir(r.frame.z), x_axis: dir(r.frame.x), face: `${found.name}:${ref}` };
  };

  const tools: ToolDef[] = [
    {
      name: "import_board",
      description:
        "Import a PCB into an assembly, as a pinned, mountable instance. Give a STEP file (step_path; the board and its parts as the EDA tool exported them: one instance per body, grouped), or a board outline DXF (dxf_path) with a JSON sidecar (sidecar object, or sidecar_path) for the mounting holes' positions, connector edges, positions and heights, and component heights. The board keeps its own coordinate frame (x, y as in the file, z = 0 its underside); mount it on a face with mount_face, or by origin and normal, or by position. The files are stored in the document by content hash (the pinned version); list_boards says when a file of the same name has been stored since. The sidecar format is in docs/electronics.md. With neither path nor hash for a file the sidecar's own outline or size is used. One undoable change; dry_run checks without saving.",
      parameters: obj(
        {
          ...DOC,
          name: { type: "string", minLength: 1, description: "Board name (default the sidecar's name, or the file's)" },
          step_path: { type: "string", minLength: 1, description: "Local .step/.stp file of the board" },
          step_hash: { type: "string", minLength: 8, description: "Or the content hash of a STEP file already in the document (list_attachments)" },
          dxf_path: { type: "string", minLength: 1, description: "Local DXF of the board outline (ASCII DXF: LINE, ARC, LWPOLYLINE; circles are mounting holes unless the sidecar lists them)" },
          dxf_hash: { type: "string", minLength: 8, description: "Or the hash of a DXF already in the document" },
          sidecar: { type: "object", description: "The sidecar JSON as an object (format graphicad-board/1)", additionalProperties: true },
          sidecar_path: { type: "string", minLength: 1, description: "Or a local sidecar .json file" },
          sidecar_hash: { type: "string", minLength: 8, description: "Or the hash of a sidecar already in the document" },
          ...MOUNT_PROPS,
          dry_run: DRY,
        },
        ["document_id"],
      ),
      mutates: true,
      async run(args) {
        try {
          const t = await target(args);
          const body: Record<string, unknown> = { action: "import_board", dry_run: args.dry_run === true };
          if (typeof args.name === "string") body.name = args.name;
          if (typeof args.step_path === "string") body.step = await upload(t.id, args.step_path, /\.(step|stp|p21)$/i, "a STEP file (.step, .stp)");
          else if (typeof args.step_hash === "string") body.step = { hash: args.step_hash };
          if (typeof args.dxf_path === "string") body.outline = await upload(t.id, args.dxf_path, /\.dxf$/i, "a DXF file");
          else if (typeof args.dxf_hash === "string") body.outline = { hash: args.dxf_hash };
          if (args.sidecar) body.sidecar = args.sidecar;
          else if (typeof args.sidecar_path === "string") body.sidecar_file = await upload(t.id, args.sidecar_path, /\.json$/i, "a JSON file");
          else if (typeof args.sidecar_hash === "string") body.sidecar_file = { hash: args.sidecar_hash };
          const mount: Record<string, unknown> = {};
          for (const k of ["position", "rotation_z", "origin", "normal", "x_axis", "offset", "flip", "anchor"]) if (args[k] !== undefined) mount[k] = args[k];
          const mf = args.mount_face as { instance: string; face: string } | undefined;
          if (mf) {
            if (mount.origin || mount.normal || mount.position) return { ok: false, error: "mount_face already gives the placement: drop origin, normal and position." };
            Object.assign(mount, await faceMount(t, mf.instance, mf.face));
          }
          if (Object.keys(mount).length) body.mount = mount;
          return await post(t, body);
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "list_boards",
      description: "The boards imported into a document: size, connector and mounting-hole counts, the files they were pinned to, whether any of those files has been stored again since (source_moved: a newer file of the same name; import_board again to take it), and the enclosure generated for each. Read-only.",
      parameters: obj({ ...DOC }, ["document_id"]),
      async run(args) {
        try {
          return await post(await target(args), { action: "boards" });
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "generate_enclosure",
      description:
        "Build a two-part enclosure (base and lid) around an imported board, as an ordinary Component feature tree you can edit afterwards: planes, sketches and extrudes only. The shell is the board outline offset by clearance and wall. Base: walls and floor; standoffs at the board's mounting holes with pilot holes for self-tapping screws; one opening per connector through the wall it faces, plus any cable pass-throughs. Lid: plate, a lip that centres it in the base, screw bosses over the standoffs with clearance holes, and optional vent slots. The result lists every feature created and what it is for, the standoffs and bosses, every aperture, and the report: connectors blocked by a wall feature or off the board (no opening cut), plus clearance violations. The enclosure parts are added to the assembly where the board is. Generating again replaces the Component. One undoable change; dry_run builds and checks without saving. With check_interference (default true) the board is then checked against the enclosure with the assembly's interference check.",
      parameters: obj({ ...DOC, board: BOARD, ...PARAM_PROPS, check_interference: { type: "boolean", description: "Check the board against the enclosure after saving (default true; not on dry_run)" }, dry_run: DRY }, ["document_id"]),
      mutates: true,
      async run(args) {
        try {
          const t = await target(args);
          const out = await post(t, { action: "generate_enclosure", dry_run: args.dry_run === true, ...(args.board ? { board: args.board } : {}), ...(paramsOf(args) ? { params: paramsOf(args) } : {}) });
          if (args.dry_run === true || args.check_interference === false || !out.applied) return out;
          return { ...out, interference: await interference(t, out) };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "list_apertures",
      description: "The openings an enclosure needs for a board's connectors and cable pass-throughs, before anything is built: for each, the wall it goes through (north is +y, east +x), its position, size and height with the clearance, and whether it is ok, blocked (the wall in front is a corner or angled, another part of the board is in front, the opening would cut into a standoff, or it reaches the floor or the lid) or outside (the connector is not on the board outline: no opening is cut). Takes the same parameters as generate_enclosure (default: the board's stored enclosure). Read-only.",
      parameters: obj({ ...DOC, board: BOARD, ...PARAM_PROPS }, ["document_id"]),
      async run(args) {
        try {
          return await post(await target(args), { action: "list_apertures", ...(args.board ? { board: args.board } : {}), ...(paramsOf(args) ? { params: paramsOf(args) } : {}) });
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "check_enclosure",
      description: "Checks of a board in its enclosure. Clearance from the sidecar's heights: every component and connector closer than min_wall to a wall or a lid screw boss, or than min_lid below the lid, or outside the cavity; the aperture report; and, when the enclosure has been generated, board-against-enclosure interference with the assembly's own interference check (the board's instances against the base and lid). Lists violations; changes nothing.",
      parameters: obj({ ...DOC, board: BOARD, ...PARAM_PROPS, min_wall: num("Smallest gap between a component and a wall (default 0.5 mm)", { minimum: 0 }), min_lid: num("Smallest gap between a component and the lid (default 0.5 mm)", { minimum: 0 }) }, ["document_id"]),
      async run(args) {
        try {
          const t = await target(args);
          const limits = { ...(typeof args.min_wall === "number" ? { wall: args.min_wall } : {}), ...(typeof args.min_lid === "number" ? { lid: args.min_lid } : {}) };
          const out = await post(t, { action: "check", ...(args.board ? { board: args.board } : {}), ...(paramsOf(args) ? { params: paramsOf(args) } : {}), ...(Object.keys(limits).length ? { limits } : {}) });
          const inter = out.interference as { instances: string[] } | undefined;
          const generated = (inter?.instances.length ?? 0) > 1;
          const violations = (out.clearance_violations as unknown[]) ?? [];
          const clash = generated && inter ? await interference(t, { interference_instances: inter.instances }) : { checked: false, reason: "no enclosure has been generated for this board yet" };
          const clashes = (clash as { clashes?: unknown[] }).clashes ?? [];
          return { ...out, interference: clash, summary: `${violations.length} clearance violation(s), ${clashes.length} interference(s)` };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "export_panel_dxf",
      description:
        "Export a flat lid or a wall (front panel) of the generated enclosure as a DXF of the outline and its openings, with a cut list for a laser or waterjet shop: layer CUT (outline and openings), LABELS (opening names, not to be cut), NOTES. panel is lid (seen from above: screw holes and vents) or a wall named by its edge, north, south, east or west (seen from outside: connector openings and cable holes). Millimetres, origin at the lower left. The cut list has every cut's centre, size and perimeter and the total cut length. With path the DXF is written there (and the cut list as CSV next to it, .csv); without, or on the hosted endpoint, both come back as text. Read-only.",
      parameters: obj({ ...DOC, board: BOARD, panel: { type: "string", enum: ["lid", "north", "south", "east", "west"], description: "Which panel (default lid)" }, labels: { type: "boolean", description: "Write the opening names on the LABELS layer (default true)" }, path: { type: "string", minLength: 1, description: "Local .dxf file to write" }, ...PARAM_PROPS }, ["document_id"]),
      async run(args) {
        try {
          const t = await target(args);
          const out = await post(t, { action: "export_panel", panel: args.panel ?? "lid", ...(args.board ? { board: args.board } : {}), ...(args.labels === false ? { labels: false } : {}), ...(paramsOf(args) ? { params: paramsOf(args) } : {}) });
          const panel = out.panel as { dxf: string; csv: string; cut_list: unknown[]; [k: string]: unknown };
          if (typeof args.path === "string") {
            const p = localPath(args.path);
            mkdirSync(dirname(p), { recursive: true });
            writeFileSync(p, panel.dxf);
            const csv = p.replace(/\.dxf$/i, "") + ".csv";
            writeFileSync(csv, panel.csv);
            const { dxf: _d, csv: _c, ...rest_ } = panel;
            void _d;
            void _c;
            return { ok: true, written: [p, csv], panel: rest_, available: out.available };
          }
          return out;
        } catch (e) {
          return failure(e);
        }
      },
    },
  ];

  /** The assembly's interference check on the board and the enclosure's parts. */
  async function interference(t: { id: string; branch: string }, out: { [k: string]: unknown }) {
    const tool = allTools().find((x) => x.name === "check_interference");
    const names = (out.interference_instances as string[] | undefined) ?? [];
    if (!tool || !names.length) return { checked: false, reason: "the interference check is not available here" };
    const head = await rest.head(t.id, t.branch);
    const asm = Object.values((head.doc as Document).tabs).find((x) => x.kind.type === "assembly" && names.every((n) => n in (((x.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.instances ?? {}) as Record<string, unknown>)));
    if (!asm) return { checked: false, reason: "the board's assembly was not found" };
    const r = await tool.run({ document_id: t.id, branch: t.branch, tab: asm.id, instances: names, same_link: false });
    if (!r.ok) return { checked: false, reason: r.error };
    const clashes = ((r.interferences as { a: string; b: string; volume_mm3: number }[]) ?? []);
    return { checked: true, clashes, summary: clashes.length ? `${clashes.length} interfering pair(s)` : "No interference between the board and the enclosure" };
  }
  return tools;
}
