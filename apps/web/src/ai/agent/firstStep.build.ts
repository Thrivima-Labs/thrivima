/**
 * Works out what firstStep.ts needs, by opening a request on an empty design with the Assistant's own code. The build
 * runs it (vite.config.ts), and early.test.ts; nothing in the app imports it.
 */
import { initSync } from "@graphicad/wasm";
import type { Document } from "../../doc/types";
import type { StudioSnapshot } from "../context";
import { blankDoc } from "./fakeStudio";
import type { FirstStep } from "./firstStep";
import { type AgentHost, forwardAgent } from "./host";
import { textOf } from "./llm";
import { openRun } from "./loop";
import { plainRules } from "./plain";

/** A new design as its page describes it to the tools (partstudio/PartStudio.tsx): they only read it to say what they are. */
function emptyHost(doc: Document, server: boolean): AgentHost {
  const tab = Object.values(doc.tabs)[0];
  if (tab?.kind.type !== "part_studio") throw new Error("A new design is one Component.");
  const ps = tab.kind;
  const snapshot = (): StudioSnapshot => ({ tabId: tab.id, tabName: tab.name, units: doc.units ?? "mm", features: [], ps, result: null, selection: [], names: { feature: () => undefined, order: () => 0 } });
  const no = () => {
    throw new Error("There is no design here.");
  };
  const branch = server ? "main" : null;
  const bag = {
    current: {
      doc: () => doc,
      branch: () => branch,
      genServer: () => (branch ? { docId: doc.id, branch } : null),
      kernelReason: () => null,
      readOnlyReason: () => null,
    } as unknown as AgentHost,
  };
  return { ...forwardAgent(bag), snapshot, waitIdle: async () => undefined, readOnly: false, apply: no, nextId: no, nextName: no, orderAfter: no, orderKeys: no, viewContext: () => null };
}

const WORDS = "a pen holder";

async function opened(server: boolean) {
  const run = await openRun({ host: emptyHost(blankDoc(), server), history: [], prompt: WORDS, plain: true });
  const [system, user] = run.messages.map((m) => textOf(m.content));
  const rules = `\n\n${plainRules()}`;
  if (!run.light || run.messages.length !== 2 || !system.endsWith(rules) || !user.startsWith(WORDS)) throw new Error("An everyday request does not begin as firstStep.ts says it.");
  return { system: system.slice(0, -rules.length), after: user.slice(WORDS.length), tools: run.tiers.tools };
}

/** `kernel`: gc_wasm_bg.wasm, where it is not loaded yet; the catalogue of features comes from it. */
export async function workOutFirstStep(kernel?: Uint8Array): Promise<FirstStep> {
  if (kernel) initSync({ module: kernel as Uint8Array<ArrayBuffer> });
  const [guest, server] = [await opened(false), await opened(true)];
  if (guest.after !== server.after || JSON.stringify(guest.tools) !== JSON.stringify(server.tools)) throw new Error("A guest's first step declares other tools than an account's.");
  return { system: { guest: guest.system, server: server.system }, after: guest.after, tools: guest.tools };
}
