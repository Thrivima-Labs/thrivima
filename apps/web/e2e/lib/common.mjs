// e2e harness core (contract C10, owner S0).
//
// Scripts call helper functions only, so a UI change touches one helper
// module instead of every script. Every watched page fails the run on a page
// error, an unexpected console error, or a request that leaves the app's
// origin: the shipped app must work air-gapped (PRD constraint, plan §5.2).
import { chromium } from "playwright";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const BROWSER_ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

// Hosts a run may contact without failing. Keep it empty: the app ships its
// fonts, icons and lighting (D-13, plan §5.2), so any request that leaves the
// app's origin fails the run.
const TOLERATED_HOSTS = [];

// Resource errors the app provokes on purpose. Anything else in the console
// is a failure.
const EXPECTED_RESOURCE_ERRORS = [
  // detectServer() probes the API; in local mode the dev proxy has no backend.
  { path: /^\/api\/health$/, status: /\b50[234]\b/ },
  // The Assistant tries the server's chat proxy first; in local mode it then calls the model host itself.
  { path: /^\/api\/ai\/(chat|usage)$/, status: /\b50[234]\b/ },
  // The server shell asks who is signed in before showing the sign-in form.
  { path: /^\/api\/auth\/me$/, status: /\b401\b/ },
  // Team's SSO card: the server answers 404 while SSO is not configured.
  { path: /^\/api\/orgs\/[^/]+\/sso$/, status: /\b404\b/ },
  // ... and the SAML card the same while SAML is not configured.
  { path: /^\/api\/orgs\/[^/]+\/saml$/, status: /\b404\b/ },
];

const state = {
  script: basename(process.argv[1] ?? "e2e", ".mjs"),
  url: null,
  out: null,
  serverLog: null,
  started: Date.now(),
  step: null,
  steps: [],
  assertions: [],
  watchers: [],
  browsers: new Set(),
  crash: null,
  finishing: false,
  handlers: false,
};

/**
 * Command line shared by every script: `node e2e/<script>.mjs [url] [outDir] [serverLog]`.
 * The URL always ends with "/" because scripts append "#/…" routes to it.
 */
export function args(argv = process.argv.slice(2)) {
  if (!state.url) {
    const [url = "http://localhost:5199/", out = "e2e-out", serverLog] = argv;
    state.url = url.endsWith("/") ? url : `${url}/`;
    state.out = resolve(out);
    state.serverLog = serverLog || null;
    mkdirSync(state.out, { recursive: true });
  }
  return { url: state.url, out: state.out, serverLog: state.serverLog };
}

/** Starts Chrome (swiftshader WebGL) with one watched page. */
export async function launch({ viewport = { width: 1440, height: 900 }, label = "page", url, ...contextOptions } = {}) {
  args();
  installHandlers();
  const browser = await chromium.launch({ channel: "chrome", args: BROWSER_ARGS });
  state.browsers.add(browser);
  const page = await newPage(browser, { viewport, label, url, ...contextOptions });
  return { browser, context: page.context(), page };
}

/**
 * A watched page in a fresh browser context: a second user gets their own
 * cookies. `url` is the app this page tests (default: the script's URL).
 */
export async function newPage(browser, { viewport = { width: 1440, height: 900 }, label, url, alsoHosts, allowConsole, phoneView = "full", ...contextOptions } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, ...contextOptions });
  // Phones open in the simple view (docs/design/mobile-chat.md §7); these scripts drive the full layout unless they
  // ask for the simple one. Set once, so a script that switches views keeps its choice over a reload.
  await context.addInitScript((v) => {
    if (location.protocol.startsWith("http") && !localStorage.getItem("graphicad.pref.phoneView")) localStorage.setItem("graphicad.pref.phoneView", v);
  }, phoneView);
  const page = await context.newPage();
  watch(page, { label, url, alsoHosts, allowConsole });
  if (process.env.E2E_CSS_COVERAGE) await trackCssRules(page);
  return page;
}

/**
 * E2E_CSS_COVERAGE=<dir>: records which CSS rules ever match on the page, in
 * every stylesheet whose text contains E2E_CSS_COVERAGE_MARK, and `finish`
 * writes { text, used: [rule start offsets] } per sheet to <dir>. It finds
 * rules no flow uses (integration week's legacy.css cut). Through CDP rather
 * than page.coverage, which skips the <style> elements the dev server injects.
 */
const cssCoverage = [];
async function trackCssRules(page) {
  const mark = process.env.E2E_CSS_COVERAGE_MARK ?? "Pre-redesign rules shared by several areas";
  const cdp = await page.context().newCDPSession(page);
  const sheets = new Map();
  const record = { label: watched.get(page)?.label ?? "page", sheets: new Map() };
  cssCoverage.push(record);
  cdp.on("CSS.styleSheetAdded", ({ header }) => {
    cdp.send("CSS.getStyleSheetText", { styleSheetId: header.styleSheetId }).then(({ text }) => {
      if (!text.includes(mark)) return;
      sheets.set(header.styleSheetId, text);
      if (!record.sheets.has(text)) record.sheets.set(text, new Set());
    }, () => {});
  });
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  await cdp.send("CSS.startRuleUsageTracking");
  record.take = async () => {
    const { coverage } = await cdp.send("CSS.takeCoverageDelta").catch(() => ({ coverage: [] }));
    for (const r of coverage) if (r.used && sheets.has(r.styleSheetId)) record.sheets.get(sheets.get(r.styleSheetId)).add(r.startOffset);
  };
  // Navigation drops a page's sheets, so usage is collected as it happens.
  record.timer = setInterval(() => void record.take(), 250);
}

async function saveCssCoverage() {
  const dir = process.env.E2E_CSS_COVERAGE;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const r of cssCoverage) {
    clearInterval(r.timer);
    await r.take().catch(() => {});
    const out = [...r.sheets].map(([text, used]) => ({ text, used: [...used] }));
    writeFileSync(join(dir, `${state.script}-${r.label}-${Date.now()}.json`), JSON.stringify(out));
  }
}

const watched = new WeakMap();

/**
 * Collects page errors, console errors and requests that leave the origin of
 * `url` (the app under test; default: the script's URL) for `finish`. Native
 * dialogs are accepted (prompts with their default value) so flows that still
 * use them keep working; they are listed in the summary. Safe to call twice
 * on one page.
 */
export function watch(page, { label, url, allowConsole = [], alsoHosts = [] } = {}) {
  if (watched.has(page)) return watched.get(page);
  const w = {
    label: label ?? `page${state.watchers.length + 1}`,
    page,
    // Host rather than origin: the app's own WebSockets (ws://) share host:port.
    host: new URL(url ?? args().url).host,
    // Hosts a flow visits on purpose (a test identity provider's sign-in page).
    alsoHosts: new Set(alsoHosts),
    pageErrors: [],
    consoleErrors: [],
    expectedConsole: 0,
    external: new Set(),
    tolerated: new Set(),
    dialogs: [],
    // Requests in flight and when one last started or ended, for networkQuiet.
    inflight: new Set(),
    lastNetwork: 0,
  };
  watched.set(page, w);
  state.watchers.push(w);
  page.on("pageerror", (e) => w.pageErrors.push(String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ")));
  page.on("crash", () => w.pageErrors.push("the page crashed"));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    const where = m.location()?.url ?? "";
    if (expectedResourceError(w, text, where) || allowConsole.some((r) => r.test(text))) w.expectedConsole++;
    else w.consoleErrors.push(where && !text.includes(where) ? `${text} (${where})` : text);
  });
  page.on("request", (r) => {
    checkOrigin(w, r.url());
    // A new document cancels the old one's requests, which Playwright may never report as finished or failed.
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) w.inflight.clear();
    w.inflight.add(r);
    w.lastNetwork = Date.now();
  });
  const settled = (r) => {
    w.inflight.delete(r);
    w.lastNetwork = Date.now();
  };
  page.on("requestfinished", settled);
  page.on("requestfailed", settled);
  page.on("websocket", (s) => checkOrigin(w, s.url()));
  page.on("dialog", (d) => {
    w.dialogs.push(`${d.type()}: ${d.message()}`);
    d.accept(d.type() === "prompt" ? d.defaultValue() || "Bracket" : undefined).catch(() => {});
  });
  return w;
}

function expectedResourceError(w, text, where) {
  if (!text.startsWith("Failed to load resource")) return false;
  let u;
  try {
    u = new URL(where);
  } catch {
    return false;
  }
  if (u.host !== w.host) return false;
  return EXPECTED_RESOURCE_ERRORS.some((e) => e.path.test(u.pathname) && e.status.test(text));
}

function checkOrigin(w, raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return;
  }
  // data:, blob: and about: URLs never leave the browser.
  if (!/^(https?|wss?):$/.test(u.protocol)) return;
  if (u.host === w.host || w.alsoHosts.has(u.host)) return;
  if (TOLERATED_HOSTS.includes(u.hostname)) w.tolerated.add(u.hostname);
  else w.external.add(raw);
}

/** Records a check; never throws, so one run reports every failed assertion. */
export function assert(cond, name, detail) {
  const ok = !!cond;
  state.assertions.push(detail === undefined ? { ok, name } : { ok, name, detail });
  process.stderr.write(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `: got ${JSON.stringify(detail)}`}\n`);
  return ok;
}

/** Names the phase a crash report points at. */
export function step(name) {
  state.step = name;
  state.steps.push({ name, at: +((Date.now() - state.started) / 1000).toFixed(1) });
  process.stderr.write(`· ${name}\n`);
}

/** Screenshot to `<outDir>/<name>.png`. */
export async function shot(page, name, opts = {}) {
  const path = join(args().out, `${name}.png`);
  await page.screenshot({ path, ...opts });
  return path;
}

/**
 * Runs `trigger` while waiting for a download and saves it to
 * `<outDir>/<fileName>`; returns its path and size.
 */
export async function download(page, trigger, fileName, { timeout = 30000 } = {}) {
  const [d] = await Promise.all([page.waitForEvent("download", { timeout }), trigger()]);
  const path = join(args().out, fileName ?? d.suggestedFilename());
  await d.saveAs(path);
  return { path, bytes: statSync(path).size, suggested: d.suggestedFilename() };
}

/**
 * Calls the gc-server API from the page, so the session cookie applies and the
 * request stays same-origin. Returns parsed JSON; throws on HTTP errors.
 */
export async function api(page, method, path, body) {
  const r = await page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(`/api${p}`, {
        method: m,
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return { status: res.status, text: await res.text() };
    },
    [method, path, body],
  );
  if (r.status >= 400) throw new Error(`${method} /api${path} → ${r.status}: ${r.text.slice(0, 200)}`);
  try {
    return r.text ? JSON.parse(r.text) : null;
  } catch {
    return r.text;
  }
}

/**
 * The bodies of a regenerate response the page received, as the page sees
 * them. The Component names the bodies it holds (`known_bodies`), and the
 * server sends those back as `{id, name, hash, unchanged: true}` only; `seen`
 * (one Map per page) keeps every full body by hash to put them back. Call it
 * for every regenerate response, previews too: a rebuild may name a body a
 * preview brought.
 */
/**
 * Calls `fn(json, request)` for every regenerate response the page receives. The app streams the
 * response into its decode worker, so `response.json()` from page.on("response") comes back empty;
 * routing reads the body first and hands the same response on unchanged.
 */
export async function onRegenerate(page, fn) {
  await page.route(/\/regenerate$/, async (route) => {
    const res = await route.fetch();
    if (route.request().method() === "POST") {
      try {
        fn(JSON.parse((await res.body()).toString("utf8")), route.request());
      } catch {
        // Not JSON (an error page): nothing to record.
      }
    }
    await route.fulfill({ response: res });
  });
}

export function regenBodies(json, seen) {
  return (json?.bodies ?? []).map((b) => {
    if (b.unchanged) return seen.get(b.hash) ?? b;
    if (b.hash) seen.set(b.hash, b);
    return b;
  });
}

/**
 * page.evaluate for the first moments after goto(). The Vite dev server keeps
 * a full reload it could not deliver (a file changed while no page was open)
 * and sends it to the next page that connects, which reloads about 20 ms
 * after load and destroys the context an evaluate is running in. Retries in
 * the reloaded page.
 */
export async function evaluateSettled(page, fn, arg) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await page.evaluate(fn, arg);
    } catch (e) {
      if (attempt >= 3 || !/Execution context was destroyed/.test(String(e?.message ?? e))) throw e;
      await page.waitForLoadState("load");
    }
  }
}

/**
 * Waits until no request of a watched page has been in flight for `quiet` ms,
 * counted from the call, so requests a hash change is about to start count too.
 * page.waitForLoadState("networkidle") cannot do this after a hash-only goto:
 * the document reached that state when it loaded, so it returns at once.
 */
export async function networkQuiet(page, { quiet = 500, timeout = 10000 } = {}) {
  const w = watched.get(page);
  if (!w) return page.waitForLoadState("networkidle", { timeout });
  const since = Date.now();
  await waitUntil(() => w.inflight.size === 0 && Date.now() - Math.max(since, w.lastNetwork) >= quiet, {
    timeout,
    interval: 50,
    message: `${quiet} ms without requests`,
  }).catch((e) => {
    const open = [...w.inflight].map((r) => `${r.method()} ${r.url()}`);
    throw new Error(open.length ? `${e.message}; still in flight: ${open.join(", ")}` : e.message);
  });
}

/** Polls `fn` until it returns a truthy value, which is returned. */
export async function waitUntil(fn, { timeout = 10000, interval = 100, message = "a condition" } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() >= end) throw new Error(`timed out after ${timeout} ms waiting for ${message}`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

/**
 * Prints the JSON summary (also written to `<outDir>/summary.json` for
 * run-all) and exits: 1 on a failed assertion, a crash, a page error, an
 * unexpected console error or an external request; 0 otherwise.
 */
export async function finish(browser, result = {}) {
  if (state.finishing) return new Promise(() => {});
  state.finishing = true;
  const summary = summarize(result);
  await saveCssCoverage();
  for (const b of new Set([...state.browsers, browser].filter(Boolean))) await b.close().catch(() => {});
  const text = JSON.stringify(summary, null, 2);
  try {
    writeFileSync(join(args().out, "summary.json"), `${text}\n`);
  } catch {
    // The summary on stdout is the fallback.
  }
  console.log(text);
  process.exit(summary.ok ? 0 : 1);
}

function summarize(result) {
  const each = (pick) => state.watchers.flatMap((w) => [...pick(w)].map((x) => (state.watchers.length > 1 ? `${w.label}: ${x}` : x)));
  const pageErrors = each((w) => w.pageErrors);
  const consoleErrors = each((w) => w.consoleErrors);
  const externalRequests = each((w) => w.external);
  const failed = state.assertions.filter((a) => !a.ok).map((a) => a.name);
  return {
    script: state.script,
    url: state.url,
    ok: !state.crash && !failed.length && !pageErrors.length && !consoleErrors.length && !externalRequests.length,
    seconds: +((Date.now() - state.started) / 1000).toFixed(1),
    crash: state.crash,
    failed,
    assertions: state.assertions,
    pageErrors,
    consoleErrors,
    externalRequests,
    tolerated: {
      externalHosts: [...new Set(state.watchers.flatMap((w) => [...w.tolerated]))],
      expectedConsoleErrors: state.watchers.reduce((n, w) => n + w.expectedConsole, 0),
      nativeDialogs: each((w) => w.dialogs),
    },
    steps: state.steps,
    result,
  };
}

function installHandlers() {
  if (state.handlers) return;
  state.handlers = true;
  // A failing top-level await arrives here too (origin "unhandledRejection").
  process.on("uncaughtException", (e) => void crash(e));
  process.on("unhandledRejection", (e) => void crash(e));
  const limit = Number(process.env.E2E_SCRIPT_TIMEOUT_MS ?? 300000);
  setTimeout(() => void crash(new Error(`still running after ${limit / 1000} s`)), limit).unref();
}

async function crash(err) {
  if (state.crash || state.finishing) return;
  const lines = String(err?.message ?? err).split("\n").filter((l) => l.trim());
  const where = String(err?.stack ?? "").split("\n").filter((l) => /\/e2e\//.test(l)).slice(0, 4).map((l) => l.trim());
  state.crash = { step: state.step, error: lines.slice(0, 8).join("\n"), at: where };
  process.stderr.write(`CRASH in "${state.step ?? "setup"}": ${lines[0]}\n`);
  for (const w of state.watchers) {
    if (w.page.isClosed()) continue;
    await w.page.screenshot({ path: join(args().out, `FAIL-${w.label}.png`), timeout: 5000 }).catch(() => {});
  }
  await finish(null, {});
}
