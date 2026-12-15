/**
 * Page-open timing against a real server (skipped unless GC_LIVE_REGEN is set):
 * the visible tab's own request (with a signal, as PartStudio sends it) and a
 * background request for every other tab (no signal, as an assembly, a
 * drawing or in-context ghosts send them), through the real provider.
 *
 *   GC_LIVE_REGEN=http://127.0.0.1:8230 GC_LIVE_DOC=<id> GC_LIVE_EMAIL=… GC_LIVE_PASSWORD=… \
 *     GC_LIVE_OUT=/tmp/x.json npx vitest run src/partstudio/serverRegen.live.test.ts
 *
 * The numbers are to "merged" (the result handed back), not to "drawn": there is no viewport here.
 */
import { describe, expect, it, vi } from "vitest";
import { detectServer } from "../api/http";
import type { Document } from "../doc/types";
import { setDecodeWorkerFactory } from "./decodeClient";
import { serverRegen as current } from "./serverRegen";

// No Node types in this package: the environment is read without them.
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
const BASE = env.GC_LIVE_REGEN;
const live = BASE ? describe : describe.skip;

live("page open against a live server", () => {
  it("draws the visible tab first and every other tab after it", { timeout: 300_000 }, async () => {
    const docId = env.GC_LIVE_DOC!;
    const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: env.GC_LIVE_EMAIL, password: env.GC_LIVE_PASSWORD }) });
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const real = globalThis.fetch;
    const t0 = performance.now();
    const requests: { tab: string; start: number; end?: number; aborted?: boolean }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const rec: (typeof requests)[number] = { tab: JSON.parse(String(init.body ?? "{}")).tab_id, start: Math.round(performance.now() - t0) };
      if (rec.tab) requests.push(rec);
      try {
        const r = await real(`${BASE}${url}`, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
        rec.end = Math.round(performance.now() - t0);
        return r;
      } catch (e) {
        rec.aborted = true;
        rec.end = Math.round(performance.now() - t0);
        throw e;
      }
    });
    // GC_LIVE_BASELINE=<module>: another copy of the provider to compare with (a file not kept in the tree).
    const serverRegen: typeof current = env.GC_LIVE_BASELINE ? ((await import(/* @vite-ignore */ env.GC_LIVE_BASELINE)) as { serverRegen: typeof current }).serverRegen : current;
    setDecodeWorkerFactory(() => null);
    try {
      // As the app does at start (App.tsx): the server's worker count is known before a document opens.
      await detectServer();
      const head = await (await real(`${BASE}/api/documents/${docId}/branches/main`, { headers: { cookie } })).json() as { doc: Document };
      const doc = head.doc;
      const tabs = Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").map((t) => t.id).sort();
      const visible = env.GC_LIVE_VISIBLE ?? tabs[0];
      const switchTo = env.GC_LIVE_SWITCH; // a tab the user opens while the rest load
      const others = tabs.filter((t) => t !== visible);
      const p = serverRegen(docId, "main");
      const done: Record<string, number> = {};
      const mark = (tab: string) => (r: unknown) => ((done[tab] = performance.now() - t0), r);
      // Effects run child first: the background requests leave before the visible tab's own.
      const bg = others.map((t) => p.regen(doc, t).then(mark(t)));
      const fg = p.regen(doc, visible, null, null, { signal: new AbortController().signal }).then(mark(`visible:${visible}`));
      let sw: Promise<unknown> | null = null;
      if (switchTo) {
        await new Promise((r) => setTimeout(r, Number(env.GC_LIVE_SWITCH_AT ?? 1500)));
        const at = performance.now() - t0;
        sw = p.regen(doc, switchTo, null, null, { signal: new AbortController().signal }).then((r) => ((done[`switch:${switchTo}`] = performance.now() - t0 - at), (done[`switch_at`] = at), r));
      }
      const results = await Promise.all([fg, ...bg, ...(sw ? [sw] : [])]);
      const all = performance.now() - t0;
      expect(results.every((r) => (r as { bodies: unknown[] }).bodies.length > 0)).toBe(true);
      const order = Object.entries(done).filter(([k]) => k !== "switch_at").sort((a, b) => a[1] - b[1]).map(([k]) => k);
      const out = { visibleMs: Math.round(done[`visible:${visible}`]), allMs: Math.round(all), visibleRank: order.indexOf(`visible:${visible}`) + 1, ...(switchTo ? { switchMs: Math.round(done[`switch:${switchTo}`]), switchAt: Math.round(done.switch_at) } : {}), requests, done: Object.fromEntries(Object.entries(done).map(([k, v]) => [k, Math.round(v)])) };
      if (env.GC_LIVE_OUT) {
        // Computed so the web package's type check (no Node types) does not resolve it.
        const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { writeFileSync(p: string, s: string): void };
        fs.writeFileSync(env.GC_LIVE_OUT, JSON.stringify(out, null, 1));
      }
    } finally {
      vi.unstubAllGlobals();
      setDecodeWorkerFactory(null);
    }
  });
});
