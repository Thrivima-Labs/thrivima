/**
 * Test support (vitest only; nothing in the app imports it): a Component
 * host for the agent built on a real LocalSession and the real gc-wasm
 * (document ops, solver, regions, catalogue), with a rebuild the test
 * controls. The scripted-model scenarios run through it exactly as the panel
 * runs them in the app.
 */
import { initSync } from "@graphicad/wasm";
import { LocalSession } from "../../doc/session";
import type { Document, Feature, Op } from "../../doc/types";
import { orderedFeatures } from "../../doc/types";
import { local } from "../../kernel/local";
import type { RegenProvider, RegenResult } from "../../partstudio/regen";
import type { AgentHost } from "./host";
import { previewRegen } from "./host";

const NODE_FS: string = "node:fs";
let ready = false;

export async function loadWasm(): Promise<void> {
  if (ready) return;
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
  ready = true;
}

export const TAB = "ps1";

export function blankDoc(): Document {
  return { id: "doc1", name: "Test", units: "mm", tabs: { [TAB]: { id: TAB, name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } } };
}

/** Rebuild rule: every feature ok, unless `fail` says otherwise for it. */
export type FailRule = (f: Feature) => string | null;

export interface FakeStudio {
  host: AgentHost;
  session: LocalSession;
  previews: (RegenResult | null)[];
  regens: Op[][];
  fail: { rule: FailRule | null };
  features(): Feature[];
}

/**
 * `regen`: a real kernel instead of the stand-in rebuild (the live voice eval runs the server's guest
 * endpoint through it). The snapshot then holds the last finished rebuild; waitIdle waits for the next.
 */
export function fakeStudio(opts: { kernel?: boolean; readOnly?: boolean; doc?: Document; regen?: RegenProvider } = {}): FakeStudio {
  const kernel = opts.kernel ?? true;
  const session = new LocalSession(opts.doc ?? blankDoc(), `test.${Math.random()}`);
  const fail: FakeStudio["fail"] = { rule: null };
  const previews: (RegenResult | null)[] = [];
  const regens: Op[][] = [];
  let n = 0;
  const regenOf = (doc: Document, tabId = TAB): RegenResult => {
    const tab = doc.tabs[tabId];
    const features: RegenResult["features"] = {};
    if (tab?.kind.type === "part_studio") {
      for (const f of Object.values(tab.kind.features)) {
        const msg = fail.rule?.(f) ?? null;
        features[f.id] = msg ? { status: "error", message: msg } : { status: "ok" };
      }
    }
    // A stand-in solid per new-body extrude: its start and end faces, enough for face sketches and refs.
    const bodies: RegenResult["bodies"] = [];
    if (tab?.kind.type === "part_studio") {
      for (const f of Object.values(tab.kind.features)) {
        if (f.kind !== "extrude" || features[f.id]?.status === "error") continue;
        const op = f.params.operation?.t === "choice" ? f.params.operation.v : "new";
        if (op !== "new") continue;
        const face = (name: string, z: number, nz: number) => ({ ref: `face:${f.id}.${name}`, start: 0, count: 0, type: "plane", area: 2400, origin: [0, 0, z] as [number, number, number], normal: [0, 0, nz] as [number, number, number] });
        bodies.push({
          id: f.id,
          name: f.name,
          kind: "solid",
          positions: new Float32Array([-30, -20, 0, 30, 20, 10]),
          normals: new Float32Array(6),
          indices: new Uint32Array(0),
          faces: [],
          faceInfo: [face("end", 10, 1), face("start", 0, -1)],
          edges: [],
          mass: { volume: 24000, area: 6800, com: [0, 0, 5] },
        });
      }
    }
    return { bodies, features, planes: {} };
  };
  const real = opts.regen;
  let last: RegenResult = { bodies: [], features: {}, planes: {} };
  let pending: Promise<unknown> = Promise.resolve();
  const rebuild = () => {
    if (!real) return;
    const doc = session.doc();
    pending = pending.then(() => real.regen(doc, TAB).then((r) => void (last = r), (e: unknown) => void (last = { bodies: [], features: {}, planes: {}, offline: true, message: String(e) })));
  };
  const provider: RegenProvider = real ?? {
    previews: false,
    noKernel: !kernel,
    regen: async (doc: Document, tab?: string) => (kernel ? regenOf(doc, tab ?? TAB) : { bodies: [], features: {}, planes: {}, offline: true, message: "no kernel" }),
  };
  const ps = () => {
    const t = session.doc().tabs[TAB];
    if (t.kind.type !== "part_studio") throw new Error("no component");
    return t.kind;
  };
  const host: AgentHost = {
    apply: (op, label) => {
      const ok = session.apply(op, { label });
      if (ok) rebuild();
      return ok;
    },
    waitIdle: async () => void (await pending),
    snapshot: () => ({
      tabId: TAB,
      tabName: "Component 1",
      units: "mm",
      features: orderedFeatures(ps()),
      ps: ps(),
      result: real ? last : kernel ? regenOf(session.doc()) : { bodies: [], features: {}, planes: {}, offline: true, message: "no kernel" },
      selection: [],
      names: { feature: (id) => ps().features[id]?.name, order: () => 0 },
    }),
    nextId: () => `f${++n}`,
    nextName: (label) => `${label} ${orderedFeatures(ps()).length + 1}`,
    orderAfter: () => local.orderKeyBetween(orderedFeatures(ps()).at(-1)?.order ?? null, null),
    orderKeys: (k) => {
      const out: string[] = [];
      let prev = orderedFeatures(ps()).at(-1)?.order ?? null;
      for (let i = 0; i < k; i++) out.push((prev = local.orderKeyBetween(prev, null)));
      return out;
    },
    readOnly: !!opts.readOnly,
    doc: () => session.doc(),
    regenPreview: (ops, signal) => {
      regens.push(ops);
      return previewRegen(provider, session.doc(), TAB, null, ops, signal);
    },
    regenTab: (tab, configuration, ops, signal) => previewRegen(provider, session.doc(), tab, configuration, ops, signal),
    kernelReason: () => (kernel ? null : "Requires a Thrivima server"),
    readOnlyReason: () => (opts.readOnly ? "This document is view only." : null),
    showPreview: (r) => previews.push(r),
    undo: () => {
      session.undo();
      rebuild();
    },
    revealFeatures: () => {},
    conversationKey: () => "doc1:ps1",
  };
  return { host, session, previews, regens, fail, features: () => orderedFeatures(ps()) };
}
