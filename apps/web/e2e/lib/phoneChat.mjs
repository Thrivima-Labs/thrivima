// Phone chat helpers (docs/design/mobile-chat.md §5.1): the chat bar at the
// bottom of a phone, its expanded sheet, the Tools sheet, and what the canvas
// shows above them. Selectors for the chat-first phone layout live here only,
// so mobile.mjs, mobile-chat.mjs and lib/mobile.mjs change together.
import { waitUntil } from "./common.mjs";

/** The same list as PHONE_QUERY in src/ui/lib/media.ts. */
export const PHONE_QUERY = "(max-width: 599px), (pointer: coarse) and (max-height: 499px)";
export const BAR = 'section.phone-chat[aria-label="Assistant"]';
const MESSAGE = "Message the assistant";
/**
 * AgentPanel's own message box. While the agent's chunk loads, AssistantPanel's Suspense fallback shows a
 * disabled box with the same name (§4.1 d); it takes no text, so it must never count as the chat being there.
 */
export const BOX = `.ai-agent textarea[aria-label="${MESSAGE}"]:not([disabled])`;

/** Whether the page is laid out for a phone (the chat bar's own gate). */
export function isPhone(page) {
  return page.evaluate((q) => matchMedia(q).matches, PHONE_QUERY);
}

export const bar = (page) => page.locator(BAR);
/** AgentPanel's message box under `root` (a page or a locator such as `bar(page)`), never the loading stand-in. */
export const composer = (root) => root.locator(".ai-agent").getByRole("textbox", { name: MESSAGE, disabled: false });

/** A visible button of the bar by its exact name ("Tools", "Show chat", "Send"…). */
export const barButton = (page, name) => bar(page).getByRole("button", { name, exact: true }).filter({ visible: true }).first();

/**
 * The bar as it is now, without waiting: null when there is none. `state` and
 * `snap` are its data attributes; `rect` its box in viewport px.
 */
export function barState(page) {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const s = b.getAttribute("data-suppressed");
    return {
      state: b.getAttribute("data-state"),
      snap: b.getAttribute("data-snap"),
      suppressed: s !== null && s !== "false",
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    };
  }, BAR);
}

/**
 * Waits for the bar and, unless `box` is false, for AgentPanel's own message box in it: the agent's chunk
 * loads lazily and its stand-in does not count. False when they never come.
 */
export async function waitBar(page, { timeout = 30000, box = true } = {}) {
  // Attached, not visible: in landscape the section itself has no box (its layer is fixed at the bottom right).
  const ok = await bar(page).waitFor({ state: "attached", timeout }).then(() => true, () => false);
  if (!ok || !box) return ok;
  return composer(bar(page)).first().waitFor({ timeout }).then(() => true, () => false);
}

/**
 * What fills the bar now, without waiting, or null when there is no bar:
 * - "chat": AgentPanel's message box shows (the only state with an Assistant to type to);
 * - "chat-hidden": the panel is mounted but its box does not show (suppressed, or a fault);
 * - "loading": the Suspense stand-in while the agent's chunk loads (§4.1 d);
 * - "pending": the quiet row before the element registers its Assistant;
 * - "failed": the error boundary's "The assistant couldn't load · Reload" (§4.1 c);
 * - "ask": "Ask the assistant in …" (§4.7);
 * - "tools": Tools alone.
 */
export function barContent(page) {
  return page.evaluate(({ sel, real }) => {
    const b = document.querySelector(sel);
    if (!b) return null;
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
    };
    if ([...b.querySelectorAll(".phone-chat-note")].some((n) => /couldn.t load/i.test(n.textContent ?? ""))) return "failed";
    const box = b.querySelector(real);
    if (box) return shown(box) ? "chat" : "chat-hidden";
    if (b.querySelector("textarea[disabled]")) return "loading";
    if (b.querySelector(".phone-chat-wait")) return "pending";
    const ask = [...b.querySelectorAll("button")].some((x) => /^Ask the assistant in /.test((x.getAttribute("aria-label") || x.textContent || "").trim()) && shown(x));
    return ask ? "ask" : "tools";
  }, { sel: BAR, real: BOX });
}

/** Waits until the bar is past "pending" and "loading" (or there is none); returns what it holds then. */
export async function waitContent(page, { timeout = 20000 } = {}) {
  const passing = ["pending", "loading"];
  // A look that fails (the page between documents) is one more step on the way, not an answer.
  const look = () => barContent(page).catch(() => "loading");
  await waitUntil(async () => !passing.includes(await look()), { timeout, interval: 200, message: "the Assistant to arrive in the chat bar" }).catch(() => {});
  return look();
}

/** Waits until the bar's data-state is `state` ("bar" or "expanded"); returns whether it got there. */
export function waitState(page, state, { timeout = 8000 } = {}) {
  return waitUntil(async () => (await barState(page))?.state === state, { timeout, interval: 100, message: `the chat bar to be "${state}"` }).then(() => true, () => false);
}

/** Waits until the bar is (or is no longer) suppressed. */
export function waitSuppressed(page, on, { timeout = 8000 } = {}) {
  return waitUntil(async () => (await barState(page))?.suppressed === on, { timeout, interval: 100, message: `the chat bar ${on ? "suppressed" : "back"}` }).then(() => true, () => false);
}

/** "Show chat": the expanded chat. */
export async function expand(page) {
  await barButton(page, "Show chat").tap();
  return waitState(page, "expanded");
}

/** "Hide chat": back to the bar. */
export async function collapse(page) {
  await barButton(page, "Hide chat").tap();
  return waitState(page, "bar");
}

/** The model settings that keep the message box without a real model; the e2e script stands in for it. */
export const MOCK_MODEL = { baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" };

/** Sets MOCK_MODEL in every page of `context` before the app loads. */
export function mockModel(context) {
  // Init scripts also run in about:blank, where storage is off limits.
  return context.addInitScript((ai) => {
    if (location.protocol.startsWith("http")) localStorage.setItem("graphicad.pref.ai", JSON.stringify(ai));
  }, MOCK_MODEL);
}

/**
 * The Assistant's scripted turns for a 60 × 40 × 10 plate: a sketch, its
 * extrusion, then the reply after `wait` ms. "${0.regions.0.ref}" is a
 * placeholder the scripted model fills in (a plain string, not a template).
 */
export function plateScript(wait = 1500) {
  return [
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } }] },
    { wait, say: "Added **Plate**, 60 × 40 × 10 mm." },
  ];
}

/** Hands `script` to the next send (dev builds only). */
export function setScript(page, script) {
  return page.evaluate((s) => {
    window.__gcAssistantScript = s;
  }, script);
}

/** Types `text` in the bar's message box and sends it with Enter, as a phone keyboard's send key does. */
export async function send(page, text) {
  const box = composer(page).first();
  await box.tap();
  await box.fill(text);
  await box.press("Enter");
}

/** "Tools" in the bar: returns the Tools sheet (dialog "Tools"), open. */
export async function openTools(page, { timeout = 8000 } = {}) {
  await barButton(page, "Tools").tap();
  const sheet = toolsSheet(page);
  await sheet.waitFor({ timeout });
  // The sheet slides up; taps during the slide land on the moving cells.
  await page.waitForTimeout(350);
  return sheet;
}

export const toolsSheet = (page) => page.getByRole("dialog", { name: "Tools" });

/** The sheet's "Find a tool" box, whichever role the field has. */
export function toolFilter(sheet) {
  const name = "Find a tool";
  return sheet.getByRole("textbox", { name }).or(sheet.getByRole("searchbox", { name })).or(sheet.getByRole("combobox", { name })).first();
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A cell of the Tools sheet by its name: `name` exactly, else a name that
 * starts with it ("Extrude" before "Extrude cut"). A RegExp is used as is.
 */
export async function toolItem(sheet, name) {
  const by = (n) => sheet.getByRole("button", { name: n }).or(sheet.getByRole("menuitem", { name: n }));
  if (name instanceof RegExp) return by(name).first();
  const exact = sheet.getByRole("button", { name, exact: true }).or(sheet.getByRole("menuitem", { name, exact: true }));
  if (await exact.count()) return exact.first();
  return by(new RegExp(`^${escapeRe(name)}\\b`)).first();
}

/** Opens Tools and taps the cell named `name`; the sheet closes and the command runs. */
export async function runTool(page, name) {
  const sheet = await openTools(page);
  const item = await toolItem(sheet, name);
  await item.scrollIntoViewIfNeeded();
  await item.tap();
  await sheet.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
}

/** The 3D canvas's box in viewport px, or null. */
export function canvasRect(page) {
  return page.evaluate(() => {
    const cv = document.querySelector(".viewport canvas");
    if (!cv) return null;
    const r = cv.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  });
}

/** Whether two boxes differ by more than `eps` px on any side. */
export function rectMoved(a, b, eps = 1) {
  if (!a || !b) return a !== b;
  return ["x", "y", "width", "height"].some((k) => Math.abs(a[k] - b[k]) > eps);
}

/**
 * One look at the page while the Assistant works: the bar, the status line,
 * focus, the canvas box, whether a request runs, and where the bodies the view
 * draws land on screen (the dev probe's world bounds, projected). `cover` is
 * the top of what the chat draws over the canvas (the bar's row or the status
 * line, whichever is higher); `body.clear` says the body's centre is on the
 * canvas, above that cover, and the canvas is what shows there.
 */
export function look(page) {
  return page.evaluate(async ({ sel, real }) => {
    const probe = await import("/src/viewport/dev/probe.ts");
    const b = document.querySelector(sel);
    const cv = document.querySelector(".viewport canvas");
    const cr = cv?.getBoundingClientRect();
    const br = b?.getBoundingClientRect();
    const st = document.querySelector(".ai-phone-status");
    const sr = st?.getBoundingClientRect();
    const stShown = !!st && !!sr && sr.width > 2 && sr.height > 2 && getComputedStyle(st).visibility !== "hidden" && !st.closest("[hidden]");
    const box = b?.querySelector(real);
    const active = document.activeElement;
    const stop = [...(b?.querySelectorAll("button") ?? [])].some((x) => /^Stop\b/.test(x.getAttribute("aria-label") || x.textContent.trim()) && x.getBoundingClientRect().width > 0);
    const s = b?.getAttribute("data-suppressed");
    const cover = Math.min(br && br.height > 0 ? br.top : Infinity, stShown ? sr.top : Infinity);
    let body = null;
    try {
      const m = probe.modelBounds();
      if (m && cr) {
        const corners = [];
        for (const x of [m.min[0], m.max[0]]) for (const y of [m.min[1], m.max[1]]) for (const z of [m.min[2], m.max[2]]) corners.push([x, y, z]);
        const pts = probe.project(corners);
        const xs = pts.map((p) => p.x + cr.left), ys = pts.map((p) => p.y + cr.top);
        const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
        const cx = (left + right) / 2, cy = (top + bottom) / 2;
        const onCanvas = cx > cr.left && cx < cr.right && cy > cr.top && cy < Math.min(cr.bottom, cover);
        const atCentre = onCanvas ? document.elementFromPoint(cx, cy) : null;
        body = {
          size: m.max.map((v, i) => +(v - m.min[i]).toFixed(2)),
          box: { left: Math.round(left), right: Math.round(right), top: Math.round(top), bottom: Math.round(bottom) },
          centre: [Math.round(cx), Math.round(cy)],
          onCanvas,
          clear: onCanvas && atCentre === cv,
          atCentre: atCentre && atCentre !== cv ? `${atCentre.tagName.toLowerCase()}.${[...atCentre.classList].slice(0, 2).join(".")}` : null,
        };
      }
    } catch (e) {
      body = { error: String(e?.message ?? e) };
    }
    return {
      t: Date.now(),
      bar: b ? { state: b.getAttribute("data-state"), suppressed: s !== null && s !== "false", top: br ? Math.round(br.top) : null } : null,
      status: stShown ? st.innerText.replace(/\s+/g, " ").trim() : null,
      statusFocused: !!st && !!active && st.contains(active),
      boxFocused: !!box && active === box,
      live: !!document.querySelector(".ai-agent .ai-live") || stop,
      stop,
      canvas: cr ? { x: Math.round(cr.x), y: Math.round(cr.y), width: Math.round(cr.width), height: Math.round(cr.height) } : null,
      cover: Number.isFinite(cover) ? Math.round(cover) : null,
      body,
      toast: [...document.querySelectorAll(".ui-toast")].map((t) => t.textContent.trim()).find((t) => /Assistant finished in/.test(t)) ?? null,
    };
  }, { sel: BAR, real: BOX });
}

/** The world bounds of the bodies the view draws (dev probe), or null when it draws none. */
export function modelBounds(page) {
  return page.evaluate(async () => (await import("/src/viewport/dev/probe.ts")).modelBounds());
}

/**
 * Every visible control in the bar (hidden or inert parts excluded) with its
 * size: the controls a finger meets at rest.
 */
export function barTargets(page) {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel);
    if (!b) return null;
    const out = [];
    for (const el of b.querySelectorAll("button, textarea, input:not([type=hidden]), select, a[href], [role=button]")) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || el.closest("[hidden], [inert]")) continue;
      const name = el.getAttribute("aria-label") || (el.textContent || "").trim().slice(0, 30) || el.tagName.toLowerCase();
      out.push({ name, w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) });
    }
    return out;
  }, BAR);
}

/** The visible box of the first element matching `selector`, or null. */
export function visibleBox(page, selector) {
  return page.evaluate((s) => {
    for (const el of document.querySelectorAll(s)) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width > 2 && r.height > 2 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest("[hidden]")) return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right };
    }
    return null;
  }, selector);
}
