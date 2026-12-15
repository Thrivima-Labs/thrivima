// @e2e-modes: server
// @e2e-timeout: 600
// E2E: a big assembly finishes loading while someone keeps editing one of its Components. An assembly of
// ASM_PARTS Components (default 300, two batch chunks) is opened while another client changes Component 0's
// depth every ASM_EDIT_MS (default 700 ms). Every Component must come back from the server, and the page must not
// throw its load away on each edit: it used to restart from the first part every time, so with steady edits the
// last parts never arrived (1,000 parts, an edit every 250 ms: 768 parts and 211 cancelled batches in 4 minutes).
// Usage: node e2e/asm-load-edits.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const N = Number(process.env.ASM_PARTS ?? 300);
const EDIT_MS = Number(process.env.ASM_EDIT_MS ?? 700);
const { browser, page } = await launch();
const result = { parts: N };

step(`a document with ${N} Components and an assembly using each once (through the API)`);
const { mode } = await shell.start(page, url);
assert(mode === "server", "server mode", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
const post = (op) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op });
const refs = (...v) => ({ t: "refs", v });
const expr = (v) => ({ t: "expr", v });
const square = (h) => ({
  t: "json",
  v: {
    points: [{ id: "a", x: -h, y: -h }, { id: "b", x: h, y: -h }, { id: "c", x: h, y: h }, { id: "d", x: -h, y: h }],
    entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }],
    constraints: [],
  },
});
const studio = (i) => ({
  id: `s${i}`, name: `Block ${i}`, order: `b${String(i).padStart(5, "0")}`, kind: {
    type: "part_studio", variables: {}, features: {
      sk: { id: "sk", name: "Sketch 1", order: "a", kind: "sketch", suppressed: false, params: { plane: refs("plane:top"), geometry: square(2 + (i % 7)) } },
      ex: { id: "ex", name: "Extrude 1", order: "b", kind: "extrude", suppressed: false, params: { profiles: refs("region:sk:l1+l2+l3+l4"), operation: { t: "choice", v: "new" }, depth: expr(`${5 + (i % 11)} mm`) } },
    },
  },
});
for (let i = 0; i < N; i += 50) {
  await post({ op: "batch", ops: Array.from({ length: Math.min(50, N - i) }, (_, k) => ({ op: "create_tab", tab: studio(i + k) })) });
}
const part = (await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: "s0" })).bodies[0].id;
const instances = {};
for (let i = 0; i < N; i++) {
  const t = [1, 0, 0, (i % 20) * 30, 0, 1, 0, Math.floor(i / 20) * 30, 0, 0, 1, 0, 0, 0, 0, 1];
  instances[`i${i}`] = { id: `i${i}`, name: `Block ${i}`, kind: "part", source: { document: docId, tab: `s${i}`, part }, transform: t, fixed: i === 0, suppressed: false, hidden: false };
}
await post({ op: "create_tab", tab: { id: "asm", name: "Big assembly", order: "c0", kind: { type: "assembly", collections: { instances } } } });

step("open the assembly while Component 0 is edited every few hundred ms");
const answered = new Set();
const requested = new Set();
let aborted = 0;
let batches = 0;
let singles = 0;
page.on("request", (r) => {
  const u = r.url();
  if (!u.includes(`/documents/${docId}/`) || !u.includes("/regenerate")) return;
  try {
    const body = JSON.parse(r.postData() ?? "{}");
    if (u.endsWith("/regenerate-batch")) for (const it of body.items ?? []) requested.add(it.tab_id);
    else {
      singles++;
      requested.add(body.tab_id);
    }
  } catch {
    // not JSON
  }
});
page.on("requestfailed", (r) => {
  if (r.url().includes("/regenerate-batch")) aborted++;
});
page.on("response", async (res) => {
  const u = res.url();
  if (!u.includes(`/documents/${docId}/`) || !u.includes("/regenerate")) return;
  let req;
  try {
    req = JSON.parse(res.request().postData() ?? "{}");
  } catch {
    return;
  }
  try {
    const text = await res.text();
    if (u.endsWith("/regenerate-batch")) {
      batches++;
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        const j = JSON.parse(line);
        if (j.ok) answered.add(req.items[j.index].tab_id);
      }
    } else if (res.ok()) answered.add(req.tab_id);
  } catch {
    // A request the page cancelled has no body.
  }
});
await page.goto(`${url.replace(/[#/]*$/, "")}/#/d/${docId}/main/asm`);
let depth = 5;
let editing = true;
const edits = (async () => {
  while (editing) {
    depth = depth >= 30 ? 5 : depth + 1;
    await post({ op: "set_param", tab: "s0", feature: "ex", key: "depth", value: expr(`${depth} mm`) }).catch(() => {});
    await new Promise((r) => setTimeout(r, EDIT_MS));
  }
})();
const t0 = Date.now();
const all = await waitUntil(() => answered.size >= N, { timeout: 240_000, interval: 500 }).then(() => true, () => false);
result.load_s = Math.round((Date.now() - t0) / 100) / 10;
result.answered = answered.size;
result.aborted_batches = aborted;
result.completed_batches = batches;
result.requested = requested.size;
result.singles = singles;
const missing = Array.from({ length: N }, (_, i) => `s${i}`).filter((t) => !answered.has(t));
result.missing_sample = missing.slice(0, 5).concat(missing.length > 5 ? [`… ${missing.length} in all`] : []);
result.never_requested = missing.filter((t) => !requested.has(t)).length;
editing = false;
await edits;
await shot(page, "asm-load-edits");
assert(all, `every Component came back while Component 0 was being edited (${answered.size}/${N} in ${result.load_s} s)`, result);
// A cancelled batch now only happens when every part it still owed was asked again (a variable change); an
// edit to one Component must not cancel the others.
assert(aborted <= 2, `edits did not cancel the assembly's batches (${aborted} cancelled)`, result);

await finish(browser, result);
