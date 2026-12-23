/** Test support (vitest only): an example's recipe run through the Assistant's own tools, as an Assistant would send it. */
import type { Document, PartStudio, Tab } from "../../../doc/types";
import { fakeStudio, type FakeStudio } from "../../../ai/agent/fakeStudio";
import { runAgent } from "../../../ai/agent/loop";
import { scriptedModel, type ScriptTurn } from "../../../ai/agent/scripted";
import type { RegenBody, RegenProvider } from "../../../partstudio/regen";
import type { SimpleExampleId } from "../make";
import { RECIPES } from "./recipes";

export type Calls = NonNullable<ScriptTurn["calls"]>;

/** Stands in for the kernel where only the steps matter: each new part has the faces and edges its outline gives it, by name. */
const names: RegenProvider = {
  async regen(doc: Document, tab: string) {
    const features = Object.values((doc.tabs[tab].kind as PartStudio).features);
    const bodies = features
      .filter((f) => f.kind === "extrude" && (f.params.operation?.v ?? "new") === "new")
      .map((f): RegenBody => {
        const lines = [...new Set(JSON.stringify(features).match(/\w+_e\d+/g))];
        const edges = lines.flatMap((a) => lines.map((b) => `edge:${f.id}.side.${a}|${f.id}.side.${b}`));
        return {
          id: f.id, name: f.name, kind: "solid", positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(0),
          faces: [], faceInfo: ["end", "start"].map((n, i) => ({ ref: `face:${f.id}.${n}`, start: 0, count: 0, type: "plane", area: 100, origin: [0, 0, 0], normal: [0, 0, i ? -1 : 1] })),
          edges: edges.map((ref) => ({ ref, points: new Float32Array(6) })), mass: { volume: 1, area: 1, com: [0, 0, 0] },
        } as unknown as RegenBody;
      });
    return { bodies, features: Object.fromEntries(features.map((f) => [f.id, { status: "ok" as const }])), planes: {} };
  },
};

/** Sends `calls` in one answer; the steps that did not go through, with why. */
export async function send(studio: FakeStudio, calls: Calls): Promise<string[]> {
  const out = await runAgent({ host: studio.host, model: scriptedModel([{ calls }, { say: "Done." }]), history: [], prompt: "a small change", plain: true });
  await studio.host.waitIdle();
  return out.steps.filter((s) => s.status !== "ok").map((s) => `${s.tool}: ${s.detail}`);
}

export async function build(id: SimpleExampleId, regen: RegenProvider = names): Promise<{ studio: FakeStudio; tab: Tab; failed: string[] }> {
  const studio = fakeStudio({ regen });
  let n = 0;
  // The same ids each time: the data is compared with what is checked in, and refs hold them.
  (studio.host as { nextId: () => string }).nextId = () => `${id}${++n}`;
  const { variables, calls } = RECIPES[id];
  const failed = await send(studio, [{ name: "set_variables", args: { variables } }, ...calls]);
  return { studio, tab: Object.values(studio.session.doc().tabs)[0], failed };
}
