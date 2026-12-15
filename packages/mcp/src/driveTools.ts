/**
 * MCP tools for mobile bases: ai-core's `drivetrainTools` (create_mobile_base,
 * set_drive_velocity, read_odometry) with a document-level host, as the
 * library tools have. Every change is checked against the branch head with
 * gc-wasm before it is saved; a new base's library parts are then rebuilt on
 * the server, one per configuration used, and any that fail are reported.
 */
import { drivetrainTools } from "@graphicad/ai-core/src/library";
import { summarizeBodies, type Document, type JsonSchema, type Op, type ToolDef } from "@graphicad/ai-core";
import { toRegenView } from "./host";
import { kernel } from "./kernel";
import type { Rest } from "./rest";

const DOC: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
};

/** The (Component, configuration) pairs a batch's new assembly instances point at. */
function partsOf(op: Op): { tab: string; configuration: string | null }[] {
  const seen = new Map<string, { tab: string; configuration: string | null }>();
  const walk = (o: Op) => {
    if (o.op === "batch") return o.ops.forEach(walk);
    if (o.op === "set_entry" && o.collection === "instances" && o.value && typeof o.value === "object") {
      const s = (o.value as { source?: { tab: string; configuration?: string | null } }).source;
      if (s) seen.set(`${s.tab}\u0000${s.configuration ?? ""}`, { tab: s.tab, configuration: s.configuration ?? null });
    }
  };
  walk(op);
  return [...seen.values()];
}

export function driveMcpTools(rest: Rest): ToolDef[] {
  let n = 0;
  const stamp = () => `${Date.now().toString(36)}${(++n).toString(36)}`;
  const template = drivetrainTools({
    doc: () => ({ id: "", name: "", tabs: {} }), newId: (p) => p, between: kernel.orderKeyBetween,
    apply: async () => ({ ok: false, error: "Pass document_id." }),
  });
  return template.map((t): ToolDef => ({
    ...t,
    parameters: { ...t.parameters, properties: { ...DOC, ...(t.parameters.properties ?? {}) }, required: ["document_id", ...(t.parameters.required ?? [])] },
    async run(args) {
      const { document_id, branch: b, ...rest_ } = args as Record<string, unknown> & { document_id: string; branch?: string };
      const info = await rest.document(document_id);
      const branch = b ?? info.default_branch ?? "main";
      let doc: Document = (await rest.head(info.id, branch)).doc;
      const [tool] = drivetrainTools({
        doc: () => doc,
        newId: (p) => `${p}${stamp()}m`,
        between: kernel.orderKeyBetween,
        readOnlyReason: () => (info.role === "viewer" || info.role === "commenter" ? `You have ${info.role} access to this document.` : null),
        async apply(op, label) {
          try {
            doc = kernel.docApply(doc, op);
          } catch (e) {
            return { ok: false, error: `The change does not apply to the document: ${e instanceof Error ? e.message : String(e)}. Nothing was saved.` };
          }
          const applied = await rest.postOp(info.id, branch, op, `Agent: ${label}`);
          const extra: Record<string, unknown> = { seq: applied.seq, document: { id: info.id, branch } };
          if (t.name === "create_mobile_base") {
            const rebuilt: Record<string, unknown>[] = [];
            let kernelMissing = false;
            for (const p of partsOf(op)) {
              const view = toRegenView(await rest.regenerate(info.id, branch, p.tab, p.configuration ? { configuration: p.configuration } : {}));
              if (!view) {
                kernelMissing = true;
                break;
              }
              const broken = Object.entries(view.features).filter(([, s]) => s.status === "error");
              rebuilt.push({ part_studio: doc.tabs[p.tab]?.name ?? p.tab, configuration: p.configuration, ...(broken.length ? { errors: broken.map(([id, s]) => ({ id, message: s.message })) } : { parts: summarizeBodies(view.bodies).length }) });
            }
            extra.rebuilt = kernelMissing ? "This server has no geometry kernel; the parts are saved but not rebuilt." : rebuilt;
          }
          return { ok: true, extra };
        },
      }).filter((x) => x.name === t.name);
      return tool.run(rest_);
    },
  }));
}
