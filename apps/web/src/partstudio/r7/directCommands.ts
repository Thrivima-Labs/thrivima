/**
 * R7-D direct editing in the Component: Press pull (Fusion's Press Pull:
 * one command that picks the edit from the selection), Select similar
 * (faces of the same recognised hole, fillet, chamfer or boss size), and the
 * Recognised features panel. The plans are ai-core's (directTools.ts), so
 * the app adds exactly the features the MCP tools add.
 */
import { ScanSearch } from "lucide-react";
import { planPressPull, queryFaces, type BodyView, type PlannedFeature } from "@graphicad/ai-core";
import type { MenuItem, ObjectParamSchema } from "../../ui";
import { PressPull } from "../../ui/icons/cad/core/direct";
import { SelectFace } from "../icons";
import { commandItem, editReason, type CommandIndex, type StudioApi, type StudioCommand } from "../commands";
import { NEEDS_SERVER } from "../regen";

export interface DirectExtra {
  /** Add planned features as one undo step; false when nothing was added. */
  addFeatures(steps: PlannedFeature[]): boolean;
  /** Opens the Recognised features panel. */
  openRecognized(): void;
}

/** The rebuild's bodies as ai-core reads them (faces carry the recognition fields). */
export function bodyViews(api: Pick<StudioApi, "bodies">): BodyView[] {
  return api.bodies.map((b) => ({ id: b.id, name: b.name, kind: b.kind, faces: b.faceInfo, edges: (b.edges ?? []) as BodyView["edges"] }));
}

const faces = (api: StudioApi, args: unknown): string[] => {
  const given = (args as { faces?: unknown } | undefined)?.faces;
  const list = Array.isArray(given) ? given.map(String) : api.selection;
  return list.filter((r) => r.startsWith("face:"));
};

/** Faces with the same recognised kind and size as `refs` (all holes Ø3, all fillets r0.5), or the same surface and radius. */
export function similarFaces(bodies: readonly BodyView[], refs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const ref of refs) {
    const f = queryFaces(bodies, { limit: 500 }).find((x) => x.ref === ref);
    if (!f) continue;
    const q = f.rec?.kind === "hole" || f.rec?.kind === "boss"
      ? { kind: f.rec.kind, diameter: f.rec.diameter, ...(f.role ? { role: f.role } : {}) }
      : f.rec?.kind === "fillet"
        ? { kind: "fillet", radius: f.rec.radius }
        : f.rec?.kind === "chamfer"
          ? { kind: "chamfer" }
          : { type: f.type, ...(f.radius_mm != null ? { radius: f.radius_mm } : {}) };
    for (const g of queryFaces(bodies, { ...q, limit: 500 })) out.add(g.ref);
  }
  return [...out];
}

export function directCommands(api: StudioApi, x: DirectExtra): StudioCommand[] {
  const editWhy = (args?: unknown) => editReason(api) ?? (api.local ? NEEDS_SERVER : faces(api, args).length ? null : "Select faces first.");
  const schema: ObjectParamSchema = {
    type: "object",
    properties: {
      faces: { type: "array", items: { type: "string", format: "ref" }, description: "Face refs; defaults to the selected faces" },
      distance: { type: "number", description: "Positive pulls out (adds material), negative presses in, mm; leave out to open the dialog" },
      radius: { type: "number", description: "New radius when the faces are fillets, mm" },
    },
  };
  return [
    {
      id: "direct.pressPull", label: "Press pull", group: "feature", icon: PressPull, keywords: ["press", "pull", "push", "offset", "face", "direct", "modify"],
      description: "Push or pull the selected faces: flat and round faces offset along their normals; a straight fillet gets a new radius.",
      params: schema,
      enabled: () => !editWhy(), disabledReason: () => editWhy(), reasonFor: editWhy,
      run: (args) => {
        const a = (args ?? {}) as { distance?: number; radius?: number };
        const picked = faces(api, args);
        const bodies = bodyViews(api);
        if (a.distance == null && a.radius == null) {
          // Interactive: the fillet is made again in its dialog; anything else offsets in the Offset face dialog with a live preview.
          const fillet = planPressPull(bodies, picked, { radius: 1 });
          if (fillet.ok && fillet.chosen === "refillet") {
            const [del, fil] = fillet.steps;
            if (x.addFeatures([del])) api.createFeature("fillet", { params: { edges: fil.params.edges as string[] }, refs: fil.params.edges as string[] });
            return;
          }
          api.createFeature("offset_face", { params: { faces: picked }, refs: picked });
          return;
        }
        const plan = planPressPull(bodies, picked, a);
        if (plan.ok) x.addFeatures(plan.steps);
      },
    },
    {
      id: "direct.selectSimilar", label: "Select similar faces", group: "edit", icon: SelectFace, keywords: ["similar", "same", "holes", "fillets", "all", "select"],
      description: "Select every face like the selected ones: holes of the same diameter, fillets of the same radius, chamfers, or faces of the same type and radius.",
      enabled: () => faces(api, undefined).length > 0, disabledReason: () => (faces(api, undefined).length ? null : "Select a face first."),
      reasonFor: (args) => (faces(api, args).length ? null : "Select a face first."),
      run: (args) => api.setSelection(similarFaces(bodyViews(api), faces(api, args))),
    },
    {
      id: "direct.recognize", label: "Recognised features", group: "panel", icon: ScanSearch, keywords: ["recognize", "recognise", "holes", "fillets", "chamfers", "bosses", "defeature", "import"],
      description: "List the holes, fillets, chamfers and bosses found on the parts (imported ones too): select them, resize holes or remove them.",
      enabled: () => !api.local, disabledReason: () => (api.local ? NEEDS_SERVER : null),
      run: () => x.openRecognized(),
    },
  ];
}

/** "Direct edit ▸ Press pull, Offset face, Move face, Delete face, Replace face, Select similar" for picked faces. */
export function directMenu(cmds: CommandIndex, faces: string[]): MenuItem | null {
  if (!faces.length) return null;
  const items = [
    commandItem(cmds, "direct.pressPull", { faces }),
    commandItem(cmds, "feature.offset_face", { params: { faces } }),
    commandItem(cmds, "feature.move_face", { params: { faces } }),
    commandItem(cmds, "feature.delete_face", { params: { faces } }),
    commandItem(cmds, "feature.replace_face", { params: { faces } }),
    faces.length === 1 ? commandItem(cmds, "feature.dome", { params: { face: faces } }) : null,
    commandItem(cmds, "direct.selectSimilar", { faces }),
  ].filter((i): i is NonNullable<typeof i> => !!i);
  return items.length ? { kind: "submenu", id: "direct.menu", label: "Direct edit", icon: PressPull, items } : null;
}
