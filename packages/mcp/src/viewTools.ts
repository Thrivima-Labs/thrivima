/**
 * `capture_view`: what an agent sees, as the app's "Capture window as
 * context" gives it to the in-app assistant: a PNG of the Component or
 * Assembly (drawn headless from the same meshes, ai-core viewRender) plus the
 * same model context payload (ai-core viewContext): picked refs with labels,
 * tab, variables, the feature tree (an assembly's: its instances, then its
 * mates with their solve state, as AssemblyStudio builds it) with suppression
 * and state, units, camera and, with `perf`, the rebuild profile (per-feature
 * ms, slowest ten, counts, the assembly solve).
 *
 * An assembly is drawn as the app shows it, from the same draw list
 * (ai-core drawList.ts): every instance that is neither suppressed nor hidden,
 * at the pose the solver gives (the saved pose when the solve fails, with a
 * warning), sub-assemblies expanded to their parts at every depth (children
 * hidden in a use of a sub-assembly left out). Parts in other documents are
 * not rebuilt here (as in mass_properties) and are listed in `not_drawn`.
 *
 * Each part is drawn in its own material (BOM material, else the material
 * and colour set on it in its Component, else CAD satin), however deep it
 * sits, lit, with a contact shadow; `quality` trades time for anti-aliasing
 * (draft 1, standard 2×2, hero 4×4 samples a pixel) and `perspective` swaps
 * the measuring orthographic camera for a photographic one.
 *
 * The camera fits everything unless told otherwise: `focus` fits the parts
 * it names (instance or part names, "a/b" paths, "prefix*", "!exclude"), and
 * `target` / `radius` give the sphere outright. The reply's `picture.framed`
 * says what was fitted.
 *
 * It runs only when called: nothing is captured on its own.
 */
import { deflateSync } from "node:zlib";
import {
  activeSection, ASK_PRESETS, assemblyData, buildViewContext, clipToSection, encodePng, expandDrawList, focusLeaves, labelRef, leafPose, lookIn, meshReport, opacityOf, orderedFeatures, partLook, partStudio, placeNormals, placePositions,
  renderView, scopeOf, sectionCuts, sectionPlane, solverInput,
  type AskPreset, type AssemblyData, type AssemblySolve, type BodyView, type Document, type MeshQuality, type DrawLeaf, type JsonSchema, type RenderMesh, type RenderOptions, type RenderQuality, type Rendered, type ToolDef, type ViewName,
} from "@graphicad/ai-core";
import { asmDataIn, asmKey, isLinkedRef, type AsmReader, type InstanceLike, type SourceRef } from "@graphicad/ai-core/src/subassembly";
import { RemoteDocHost } from "./docTools";
import { RemoteHost } from "./host";
import { MESH_QUALITY_ARG } from "./meshArgs";
import type { Rest } from "./rest";

const VIEWS: ViewName[] = ["iso", "front", "back", "top", "bottom", "left", "right"];
const QUALITY_NAMES: RenderQuality[] = ["draft", "standard", "hero"];

/** What the camera fits: `focus` picks drawn parts by name (indices into the meshes), `target`/`radius` a sphere outright. */
interface Fit {
  meshes: number[] | null;
  focus?: string[];
  unmatched?: string[];
}

/** The parts `focus` names among the drawn ones (their names from the top), as mesh indices. */
function fitOf(a: CaptureArgs, drawn: readonly { names: readonly string[] }[]): Fit {
  if (!a.focus?.length) return { meshes: null };
  const { picked, unmatched } = focusLeaves(drawn, a.focus);
  const meshes = drawn.flatMap((d, k) => (picked.has(d) ? [k] : []));
  return { meshes, focus: a.focus, ...(unmatched.length ? { unmatched } : {}) };
}

/** The picture's options from the call's arguments. */
const renderOpts = (a: CaptureArgs, fit: Fit = { meshes: null }): RenderOptions => ({
  width: a.width, height: a.height, view: a.view, quality: a.quality, perspective: a.perspective, fov: a.fov, ...(a.zebra ? { zebra: true } : {}),
  ...(fit.meshes || a.target || a.radius ? { frame: { meshes: fit.meshes, target: (a.target as [number, number, number] | undefined) ?? null, radius: a.radius ?? null } } : {}),
});

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** What the reply says about the picture, and what the camera was fitted to. */
const pictureInfo = (p: Rendered, a: CaptureArgs, bytes: number, fit: Fit = { meshes: null }) => ({
  width: p.width, height: p.height, view: a.view ?? "iso", bytes,
  quality: p.stats.quality, projection: p.camera.projection, ...(p.camera.fov ? { fov: p.camera.fov } : {}), render_ms: p.stats.ms,
  framed: {
    by: p.framed.by, target_mm: p.framed.target.map(r3), radius_mm: r3(p.framed.radius), parts: p.framed.meshes,
    ...(fit.focus ? { focus: fit.focus } : {}),
    ...(fit.unmatched ? { unmatched: fit.unmatched } : {}),
    ...(fit.meshes && !fit.meshes.length ? { note: "focus named none of the drawn parts: everything is fitted" } : {}),
  },
});

export function viewMcpTools(rest: Rest): ToolDef[] {
  const params: JsonSchema = {
    type: "object",
    properties: {
      document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
      branch: { type: "string", minLength: 1, description: "Branch name; default main" },
      tab: { type: "string", minLength: 1, description: "Component or Assembly tab id or name; default the first Component" },
      view: { type: "string", enum: VIEWS, description: "Which way to look (default iso)" },
      width: { type: "integer", minimum: 64, maximum: 2048, description: "Picture width in px (default 1024)" },
      height: { type: "integer", minimum: 64, maximum: 2048, description: "Picture height in px (default 768)" },
      refs: { type: "array", items: { type: "string" }, maxItems: 40, description: "Refs the question is about (faces, edges, features, parts; in an assembly, instances: \"instance:<id>\", or an instance id or name): named in the context, their parts drawn highlighted" },
      perf: { type: "boolean", description: "Add the rebuild profile: per-feature rebuild ms, the slowest ten, body and face counts" },
      question: { type: "string", enum: ASK_PRESETS.map((p) => p.id), description: "The preset this is for (explain, improve, slow, dfm); the reply carries its prompt" },
      quality: { type: "string", enum: QUALITY_NAMES, description: "draft: fastest, 1 sample a pixel (well under 2 s for a few hundred parts at 1600×1200); standard (default): 2×2 anti-aliasing, ambient occlusion; hero: 4×4, finer shadow, for a picture to show people (several seconds)" },
      perspective: { type: "boolean", description: "Photographic perspective instead of the default orthographic (true lengths, the view to reason about sizes in)" },
      fov: { type: "number", minimum: 10, maximum: 90, description: "Vertical field of view in degrees with perspective (default 30)" },
      focus: {
        type: "array", items: { type: "string", minLength: 1 }, maxItems: 40,
        description: "Frame these parts instead of everything (the rest is still drawn): instance or part names anywhere on a part's path (\"chassis\"), a path from the top (\"rover/arm\"), a prefix (\"servo_*\"); \"!name\" leaves matches out of the fit (\"!mast\"). Case-insensitive. picture.framed says what was fitted",
      },
      target: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Point to aim at, mm [x, y, z] (default the centre of what is fitted)" },
      radius: { type: "number", exclusiveMinimum: 0, description: "Radius in mm of the sphere that fills the picture (default the fitted parts' bounding sphere)" },
      mesh_quality: MESH_QUALITY_ARG,
      zebra: { type: "boolean", description: "Zebra stripes instead of materials: parallel stripes reflected in the surface normals. Stripes run on unbroken across a curvature-continuous (G2) seam, kink across a tangent-only (G1) one and break across a crease, so a picture proves smoothness. Use mesh_quality fine for close-ups" },
    },
    required: ["document_id"],
    additionalProperties: false,
  };
  return [
    {
      name: "capture_view",
      description:
        "A picture of a Component (PNG, as image content) plus its model context: the refs you name with their labels and kinds, the tab, document variables, the feature tree with suppression and state, units and the camera pose; with perf, the rebuild profile (per-feature rebuild ms, the slowest ten, body and face counts). The same context the app's Ask AI about this item sends, so you can reason with what you see. tab may name an Assembly: the picture is its instances at their solved poses, the context's features are its instances then its mates (with solve errors), and the reply adds assembly (the solve, each instance drawn or not and why); perf adds the solve and source rebuild times. Read only; captured only when you call it.",
      parameters: params,
      async run(args) {
        const a = args as unknown as CaptureArgs;
        if (a.tab) {
          // Only a named tab can be an assembly (the default is the first Component), so only then is the head read first.
          const dh = await RemoteDocHost.open(rest, a.document_id, a.branch);
          const want = a.tab.toLowerCase();
          const t = Object.values(dh.doc().tabs).find((x) => x.id === a.tab || x.name.toLowerCase() === want);
          if (t?.kind.type === "assembly") {
            dh.meshQuality = a.mesh_quality;
            return captureAssembly(dh, t.id, a);
          }
        }
        const host = await RemoteHost.open(rest, a.document_id, a.branch, a.tab, a.mesh_quality);
        const doc = host.doc();
        const ps = partStudio(doc, host.tabId());
        if (!ps) return { ok: false, error: "That tab is not a Component: capture_view draws Components and Assemblies." };
        const view = host.regen();
        const bodies = view?.bodies ?? [];
        const refs = a.refs ?? [];
        const owns = (b: (typeof bodies)[number], r: string) => r === `body:${b.id}` || b.faces.some((f) => f.ref === r) || b.edges.some((e) => e.ref === r);
        const parts = (ps.collections?.parts ?? {}) as Record<string, unknown>;
        const shown = bodies.filter((b) => b.mesh);
        const meshes: RenderMesh[] = shown.map((b) => ({
          positions: b.mesh!.positions, indices: b.mesh!.indices, normals: b.mesh!.normals ?? null,
          highlight: refs.some((r) => owns(b, r)), appearance: partLook({ part: parts[b.id] }),
        }));
        const fit = fitOf(a, shown.map((b) => ({ names: [b.name ?? b.id, b.id] })));
        // The section view the app shows, cut here too (no cap), so a sectioned part is seen from the inside.
        const sec = activeSection(doc.tabs[host.tabId()]);
        const cut = sec?.on ? sectionPlane(sec) : null;
        const picture = renderView(cut ? meshes.map((m, k) => (sectionCuts(sec!, shown[k].id) ? clipToSection(m, cut) : m)) : meshes, renderOpts(a, fit));
        const png = encodePng(picture.rgba, picture.width, picture.height, (raw) => new Uint8Array(deflateSync(raw, { level: 6 })));
        const names = {
          feature: (id: string) => ps.features[id]?.name,
          body: (id: string) => bodies.find((b) => b.id === id)?.name,
        };
        const vars = scopeOf(host, ps);
        const ctx = buildViewContext(
          {
            tab: { kind: "part_studio", name: doc.tabs[host.tabId()]?.name ?? "Component" },
            document: doc.name,
            picked: refs.map((r) => ({ ref: r, label: labelRef(r, names) })),
            variables: Object.entries(vars).map(([name, expr]) => ({ name, expr })),
            features: orderedFeatures(ps).map((f) => {
              const st = view?.features[f.id] as { status?: "ok" | "warning" | "error"; message?: string; ms?: number } | undefined;
              return { name: f.name, kind: f.kind, suppressed: !!f.suppressed, status: st?.status, message: st?.message, ms: st?.ms };
            }),
            units: doc.units ?? "mm",
            camera: picture.camera,
            counts: { bodies: bodies.length, faces: bodies.reduce((n, b) => n + b.faces.length, 0), triangles: meshes.reduce((n, m) => n + m.indices.length / 3, 0) },
          },
          { perf: !!a.perf, preset: a.question, capturedAt: new Date().toISOString() },
        );
        return {
          ok: true,
          ...(picture.covered ? {} : { note: bodies.length ? "The parts are outside the picture." : "Nothing to draw: the Component has no parts yet." }),
          ...(cut ? { section: sectionNote(cut) } : {}),
          ...(a.question ? { prompt: ASK_PRESETS.find((p) => p.id === a.question)!.prompt } : {}),
          context: ctx.payload,
          context_tokens: ctx.tokens,
          picture: pictureInfo(picture, a, png.length, fit),
          ...meshOf(shown),
          image: { media_type: "image/png", data: Buffer.from(png).toString("base64") },
          document: { id: a.document_id, branch: host.target.branch, tab: host.target.tab },
        };
      },
    },
  ];
}

/** What the reply says about a section it drew: the plane, and that the cut faces are open (no cap). */
const sectionNote = (cut: { normal: number[]; constant: number }) => ({
  removes_along: cut.normal.map((v) => Math.round(v * 1e4) / 1e4),
  constant: Math.round(cut.constant * 1e3) / 1e3,
  note: "Drawn with the active section view: the half it removes is cut away; the cut faces are left open (no cap).",
});

/** The reply's `mesh`: what the drawn display meshes are (quality, triangles, sliver %, p95 aspect), so the number sits next to the picture. */
const meshOf = (bodies: readonly BodyView[]) => {
  const m = meshReport(bodies);
  return m ? { mesh: m } : {};
};

interface CaptureArgs {
  document_id: string; branch?: string; tab?: string; view?: ViewName; width?: number; height?: number; refs?: string[]; perf?: boolean; question?: AskPreset;
  quality?: RenderQuality; perspective?: boolean; fov?: number; mesh_quality?: MeshQuality; zebra?: boolean;
  focus?: string[]; target?: number[]; radius?: number;
}

type M16 = number[];

const roundMs = (x: number) => Math.round(x * 100) / 100;

/** An Assembly tab as capture_view's Component reply: picture, context, document; plus `assembly`. */
async function captureAssembly(dh: RemoteDocHost, tabId: string, a: CaptureArgs) {
  const doc = dh.doc();
  const tab = doc.tabs[tabId];
  const data: AssemblyData = assemblyData((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections);
  const instances = Object.values(data.instances).sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }) || x.id.localeCompare(y.id));
  const mates = Object.values(data.mates);
  const warnings: string[] = [];

  // Poses as the app shows them: solved; the saved ones when the solve fails.
  let solve: AssemblySolve | null = null;
  let solveMs: number | undefined;
  if (instances.length) {
    const t0 = performance.now();
    try {
      solve = dh.assembly.solve(solverInput(data));
      solveMs = performance.now() - t0;
    } catch (e) {
      warnings.push(`The assembly did not solve (${e instanceof Error ? e.message : String(e)}); instances are drawn at their saved poses.`);
    }
  }
  const poseOf = (id: string): M16 => solve?.transforms[id] ?? data.instances[id].transform;

  // Each source Component is rebuilt once (RemoteDocHost caches by tab and configuration); its time is kept for perf.
  const rebuildMs = new Map<string, number>();
  const bodyOf = async (src: { tab: string; part?: string; configuration?: string | null }): Promise<{ error: string } | { body: BodyView }> => {
    const t0 = performance.now();
    const regen = await dh.regenTab(src.tab, src.configuration ?? null);
    const key = `${doc.tabs[src.tab]?.name ?? src.tab}${src.configuration ? ` (${src.configuration})` : ""}`;
    if (!rebuildMs.has(key)) rebuildMs.set(key, performance.now() - t0);
    if (!regen) return { error: "this server has no geometry kernel" };
    const b = regen.bodies.find((x) => x.id === src.part);
    if (!b) return { error: `its part ${JSON.stringify(src.part)} is not in ${doc.tabs[src.tab]?.name ?? src.tab} any more` };
    if (!b.mesh || !b.mesh.indices.length) return { error: "its part has no mesh to draw" };
    return { body: b };
  };
  const readAsm: AsmReader = async (ref) => {
    if (!isLinkedRef(ref)) return asmDataIn(doc as never, ref.tab);
    const other = await dh.linkedDoc(ref.document, ref.version ?? null);
    return other ? asmDataIn(other as never, ref.tab) : null;
  };
  const linked = (s: { document?: string; version?: string | null }) => isLinkedRef(s as SourceRef) || (!!s.document && s.document !== doc.id);

  // What the question is about: instance refs, ids or names.
  const refs = a.refs ?? [];
  const instanceOfRef = (r: string) => {
    const k = r.startsWith("instance:") ? r.slice(9) : r;
    return instances.find((i) => i.id === k) ?? instances.find((i) => i.name.toLowerCase() === k.toLowerCase());
  };
  const picked = new Set(refs.map(instanceOfRef).filter((i): i is NonNullable<typeof i> => !!i).map((i) => i.id));

  // The draw list (ai-core drawList.ts, shared with the app's viewport): every part at any depth, each with its own
  // source, so its own look: the BOM's material, else the material and colour set in its Component.
  const look = lookIn(doc as never);
  const list = await expandDrawList(instances as unknown as InstanceLike[], readAsm, { host: { key: asmKey({ document: doc.id, tab: tabId }), name: tab.name } });
  const byOwner = new Map<string, DrawLeaf[]>();
  for (const l of list.leaves) (byOwner.get(l.owner) ?? byOwner.set(l.owner, []).get(l.owner)!).push(l);
  const skippedOf = new Map(list.skipped.map((x) => [x.owner, x.reason]));

  // The section view the app shows, cut here too (no cap): its scope names top-level instances.
  const sec = activeSection(tab);
  const cut = sec?.on ? sectionPlane(sec) : null;
  const meshes: RenderMesh[] = [];
  const meshLeaves: DrawLeaf[] = [];
  const drawnBodies: BodyView[] = [];
  const drawn: { id: string; name: string; kind: string; drawn: boolean; parts?: number; reason?: string; position_mm?: number[] }[] = [];
  for (const inst of instances) {
    const pose = poseOf(inst.id);
    const row = { id: inst.id, name: inst.name, kind: inst.kind === "assembly" ? "sub-assembly" : "part instance", position_mm: [pose[3], pose[7], pose[11]].map((v) => Math.round(v * 1000) / 1000) };
    if (inst.suppressed || inst.hidden) {
      drawn.push({ ...row, drawn: false, reason: inst.suppressed ? "suppressed" : "hidden" });
      continue;
    }
    const instOpacity = opacityOf(inst as { appearance?: unknown });
    if (instOpacity <= 0.001) {
      drawn.push({ ...row, drawn: false, reason: "hidden (opacity 0)" });
      continue;
    }
    const skipped = skippedOf.get(inst.id);
    if (skipped) {
      drawn.push({ ...row, drawn: false, reason: skipped });
      continue;
    }
    const highlight = picked.has(inst.id);
    const isSub = inst.kind === "assembly";
    let n = 0;
    const missed: string[] = [];
    for (const leaf of byOwner.get(inst.id) ?? []) {
      const label = leaf.names.slice(1).join(" › ");
      if (linked(leaf.source)) {
        missed.push(isSub ? `${label}: in another document` : "a part in another document (not rebuilt here)");
        continue;
      }
      const r = await bodyOf(leaf.source);
      if ("error" in r) {
        missed.push(isSub ? `${label}: ${r.error}` : r.error);
        continue;
      }
      drawnBodies.push(r.body);
      const m = leafPose(pose, leaf);
      const baseLook = look(leaf.source);
      const opacity = Math.min(1, Math.max(0, (leaf.opacity ?? instOpacity) * (baseLook?.opacity ?? 1)));
      const placed: RenderMesh = {
        positions: placePositions(r.body.mesh!.positions, m),
        indices: r.body.mesh!.indices,
        normals: placeNormals(r.body.mesh!.normals, m),
        highlight,
        appearance: baseLook,
        ...(opacity < 1 ? { opacity } : {}),
      };
      meshes.push(cut && sectionCuts(sec!, inst.id) ? clipToSection(placed, cut) : placed);
      meshLeaves.push(leaf);
      n++;
    }
    if (!isSub) drawn.push(n ? { ...row, drawn: true, parts: 1 } : { ...row, drawn: false, reason: missed[0] ?? "nothing to draw" });
    else drawn.push({ ...row, drawn: n > 0, parts: n, ...(missed.length ? { reason: `not drawn: ${missed.join("; ")}` } : {}) });
  }

  const fit = fitOf(a, meshLeaves);
  const picture = renderView(meshes, renderOpts(a, fit));
  const png = encodePng(picture.rgba, picture.width, picture.height, (raw) => new Uint8Array(deflateSync(raw, { level: 6 })));
  const mateState = (id: string) => solve?.mates.find((x) => x.id === id);
  const sourceRebuildMs = [...rebuildMs.values()].reduce((s, x) => s + x, 0);
  const ctx = buildViewContext(
    {
      tab: { kind: "assembly", name: tab.name },
      document: doc.name,
      picked: refs.map((r) => {
        const i = instanceOfRef(r);
        return { ref: i && !r.startsWith("instance:") ? `instance:${i.id}` : r, label: i ? `${i.name}${i.kind === "assembly" ? " (sub-assembly)" : ""}` : r };
      }),
      variables: Object.entries((doc as Document).variables ?? {}).map(([name, expr]) => ({ name, expr: String(expr) })),
      // AssemblyStudio's tree: instances, then mates named after what they join, with the solve's verdict.
      features: [
        ...instances.map((i) => ({ name: i.name, kind: i.kind === "assembly" ? "sub-assembly" : "part instance", suppressed: !!i.suppressed || !!i.hidden })),
        ...mates.map((m) => {
          const r = mateState(m.id);
          const bad = r && (r.status === "unsatisfied" || r.status === "invalid");
          return { name: m.name ?? `${m.kind} mate`, kind: `${m.kind} mate`, suppressed: !!m.suppressed, ...(bad ? { status: "error" as const, message: r.message ?? r.status } : r?.status === "redundant" ? { status: "warning" as const, message: "redundant" } : {}) };
        }),
      ],
      units: doc.units ?? "mm",
      camera: picture.camera,
      counts: { bodies: meshes.length, faces: 0, triangles: meshes.reduce((n, m) => n + m.indices.length / 3, 0) },
      ...(solveMs != null ? { solveMs } : {}),
      ...(rebuildMs.size ? { totalMs: sourceRebuildMs + (solveMs ?? 0) } : {}),
    },
    { perf: !!a.perf, preset: a.question, capturedAt: new Date().toISOString() },
  );
  const notDrawn = drawn.filter((d) => !d.drawn && d.reason !== "suppressed" && d.reason !== "hidden");
  return {
    ok: true,
    ...(picture.covered ? {} : { note: instances.length ? "Nothing to draw: no instance here has a mesh this server can rebuild." : "Nothing to draw: the assembly has no instances yet." }),
    ...(cut ? { section: sectionNote(cut) } : {}),
    ...(a.question ? { prompt: ASK_PRESETS.find((p) => p.id === a.question)!.prompt } : {}),
    context: ctx.payload,
    context_tokens: ctx.tokens,
    picture: pictureInfo(picture, a, png.length, fit),
    ...meshOf(drawnBodies),
    image: { media_type: "image/png", data: Buffer.from(png).toString("base64") },
    document: { id: a.document_id, branch: dh.branch, tab: tabId },
    assembly: {
      solve: solve ? { status: solve.status, dof: solve.dof, ...(solveMs != null ? { ms: roundMs(solveMs) } : {}) } : null,
      instances: drawn,
      mates: mates.map((m) => ({ id: m.id, name: m.name, kind: m.kind, ...(m.suppressed ? { suppressed: true } : {}), ...(mateState(m.id) ? { status: mateState(m.id)!.status } : {}) })),
      ...(notDrawn.length ? { not_drawn: notDrawn.map((d) => `${d.name}: ${d.reason}`) } : {}),
      ...(a.perf && rebuildMs.size ? { source_rebuild_ms: Object.fromEntries([...rebuildMs].map(([k, v]) => [k, roundMs(v)])) } : {}),
      ...(warnings.length ? { warnings } : {}),
    },
  };
}
