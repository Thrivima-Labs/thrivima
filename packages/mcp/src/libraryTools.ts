/**
 * MCP tools for the standard parts library: ai-core's `libraryTools` with a
 * document-level host. Each insert is checked before it is saved: the ops
 * must apply to the branch head (gc-wasm, as the server will), and afterwards
 * the library Component is rebuilt in the inserted configuration so the
 * result reports the part's real volume and size.
 */
import { libraryTools } from "@graphicad/ai-core/src/library";
import { resolveAttach, summarizeBodies, type Document, type JsonSchema, type ToolDef } from "@graphicad/ai-core";
import { toRegenView } from "./host";
import { kernel } from "./kernel";
import type { Rest } from "./rest";

const DOC: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
};

export function libraryMcpTools(rest: Rest): ToolDef[] {
  let n = 0;
  const stamp = () => `${Date.now().toString(36)}${(++n).toString(36)}`;
  // The catalogue needs no document: describe the tools from a stand-in host.
  const template = libraryTools({
    doc: () => ({ id: "", name: "", tabs: {} }), newId: (p) => p, between: kernel.orderKeyBetween,
    apply: async () => ({ ok: false, error: "Pass document_id." }),
  });
  return template.map((t): ToolDef => {
    const needsDoc = t.name === "insert_standard_part";
    if (!needsDoc) return t;
    return {
      ...t,
      parameters: { ...t.parameters, properties: { ...DOC, ...(t.parameters.properties ?? {}) }, required: ["document_id", ...(t.parameters.required ?? [])] },
      async run(args) {
        const { document_id, branch: b, ...rest_ } = args as Record<string, unknown> & { document_id: string; branch?: string };
        const info = await rest.document(document_id);
        const branch = b ?? info.default_branch ?? "main";
        const head = await rest.head(info.id, branch);
        let doc: Document = head.doc;
        const [tool] = libraryTools({
          doc: () => doc,
          newId: (p) => `${p}${stamp()}m`,
          between: kernel.orderKeyBetween,
          readOnlyReason: () => (info.role === "viewer" || info.role === "commenter" ? `You have ${info.role} access to this document.` : null),
          // A connector on an instance's face or edge, found by the resolver the app uses (onto placement).
          async connectorOn(asmTab, instance, ref, flip) {
            const tab = doc.tabs[asmTab];
            const insts = Object.values(((tab?.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.instances ?? {}) as Record<string, { id: string; name: string; transform: number[]; source: { tab: string; part: string; configuration?: string | null } }>);
            const k = instance.trim().toLowerCase();
            const inst = insts.find((i) => i.id === instance) ?? insts.find((i) => i.name.toLowerCase() === k);
            if (!inst) return { error: `no instance ${JSON.stringify(instance)} in ${tab?.name ?? asmTab}` };
            const regen = toRegenView(await rest.regenerate(info.id, branch, inst.source.tab, inst.source.configuration ? { configuration: inst.source.configuration } : {}));
            const body = regen?.bodies.find((b) => b.id === inst.source.part);
            if (!body) return { error: `${inst.name}'s part is not rebuilt (no geometry kernel, or the part is gone)` };
            const attach = { ref, ...(flip ? { flip: true } : {}) };
            const r = resolveAttach({ origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1], attach }, body);
            if (r.state !== "ok") return { error: `${inst.name} has no face or edge ${JSON.stringify(ref)} a connector can sit on (find_faces / find_edges on its Component)` };
            const f = r.frame, t = inst.transform;
            const y = [f.z[1] * f.x[2] - f.z[2] * f.x[1], f.z[2] * f.x[0] - f.z[0] * f.x[2], f.z[0] * f.x[1] - f.z[1] * f.x[0]];
            const local = [f.x[0], y[0], f.z[0], f.origin[0], f.x[1], y[1], f.z[1], f.origin[1], f.x[2], y[2], f.z[2], f.origin[2], 0, 0, 0, 1];
            const world = new Array(16).fill(0);
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let q = 0; q < 4; q++) world[i * 4 + j] += t[i * 4 + q] * local[q * 4 + j];
            return { instance: inst.id, name: inst.name, connector: { origin: f.origin, x_axis: f.x, z_axis: f.z, ref, attach }, world };
          },
          async apply(op, label, touched) {
            try {
              doc = kernel.docApply(doc, op);
            } catch (e) {
              return { ok: false, error: `The insert does not apply to the document: ${e instanceof Error ? e.message : String(e)}. Nothing was saved.` };
            }
            const applied = await rest.postOp(info.id, branch, op, `Agent: ${label}`);
            const check = toRegenView(await rest.regenerate(info.id, branch, touched.tab, touched.configuration ? { configuration: touched.configuration } : {}));
            const broken = check ? Object.entries(check.features).filter(([, s]) => s.status === "error") : [];
            return {
              ok: true,
              extra: {
                seq: applied.seq,
                document: { id: info.id, branch },
                ...(check ? { rebuilt: { parts: summarizeBodies(check.bodies), ...(broken.length ? { errors: broken.map(([id, s]) => ({ id, message: s.message })) } : {}) } } : { rebuilt: "This server has no geometry kernel; the part is saved but not rebuilt." }),
              },
            };
          },
        }).filter((x) => x.name === t.name);
        return tool.run(rest_);
      },
    };
  });
}
