// App shell helpers (contract C10, owner S4): sign-in, dashboards, documents,
// element tabs, the command palette, header Export, onboarding and Learn.
import { readFileSync } from "node:fs";
import { api, download, evaluateSettled, networkQuiet, waitUntil } from "./common.mjs";

export const PASSWORD = "correct horse battery";
const ONBOARDED = "graphicad.onboarded";

/** True when a gc-server answers behind `url` (server mode); local mode has no backend. */
export async function serverMode(url) {
  try {
    const r = await fetch(new URL("api/health", url));
    return r.ok && (await r.json())?.status === "ok";
  } catch {
    return false;
  }
}

/** Opens the app ready to work in either mode: a new account in server mode, empty storage in local mode. */
export async function start(page, url, opts = {}) {
  if (await serverMode(url)) return { mode: "server", user: await register(page, url, opts) };
  await freshLocal(page, url);
  return { mode: "local", user: null };
}

/** Local mode with empty browser storage; onboarding stays pending when `onboarded` is false. */
export async function freshLocal(page, url, { onboarded = true } = {}) {
  await page.goto(`${url}#/`);
  await evaluateSettled(page, ([key, onb]) => {
    localStorage.clear();
    if (onb) localStorage.setItem(key, "1");
  }, [ONBOARDED, onboarded]);
  await page.reload();
  if (!onboarded) return;
  // The welcome is a modal that hides the page from role queries. If a racing first load
  // still opened it, close it the way a user would.
  const welcome = page.getByRole("dialog", { name: /Welcome to Thrivima/ });
  if (await welcome.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
    await page.keyboard.press("Escape");
    await welcome.waitFor({ state: "detached" }).catch(() => {});
  }
}

/** Creates an account through the sign-up form and lands on the dashboard. */
export async function register(page, url, { name = "Ada Lovelace", email, password = PASSWORD, prefix = "e2e" } = {}) {
  // The random part keeps parallel runs from colliding on one millisecond.
  email ??= `${prefix}${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`;
  await page.goto(`${url}#/`);
  await evaluateSettled(page, (key) => localStorage.setItem(key, "1"), ONBOARDED);
  await page.reload();
  await page.getByRole("button", { name: /Create an account/ }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await dashboard(page);
  return { name, email, password };
}

/** The dashboard's main button: "New part" on a phone. */
const NEW = /^New (document|part)$/;

function dashboard(page, timeout = 15000) {
  return page.getByRole("button", { name: NEW }).first().waitFor({ timeout });
}

/** The document id in the current URL (`#/d/<id>/…`), or null. */
export function docId(page) {
  const m = page.url().match(/#\/d\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function documentOpened(page, timeout = 20000) {
  return waitUntil(() => docId(page), { timeout, message: "a document to open" });
}

/**
 * Dashboard "New document"; returns the new document's id. D-14: it is made
 * at once as "Untitled document" and opens with its name ready to type over;
 * the first click elsewhere leaves it unchanged.
 */
export async function newDocument(page) {
  await page.getByRole("button", { name: NEW }).first().click();
  return documentOpened(page);
}

/** Local dashboard "New from sample"; returns the new document's id. */
export async function newFromSample(page) {
  await page.getByRole("button", { name: "New from sample" }).click();
  return documentOpened(page);
}

/** Navigates to a branch of a server document. */
export async function openDocument(page, url, id, branch = "main") {
  await page.goto(`${url}#/d/${id}/${encodeURIComponent(branch)}`);
}

/** Waits for the collaboration socket to report "live" (server mode). */
export async function waitLive(page, { timeout = 15000 } = {}) {
  await page.locator(".conn.live").first().waitFor({ timeout });
}

/** Clicks the element tab whose name contains `name` (string or RegExp). */
export async function openElementTab(page, name) {
  // The Document navigator's row (or the classic strip's tab); a row in a folded group, a folded section or a
  // collapsed dock is not on screen, and then the header's element switcher finds it by name.
  const row = page.locator(".tab").filter({ hasText: name }).first();
  if (await row.isVisible().catch(() => false)) return row.click();
  await switchElement(page, name);
}

/** Opens an element through the header's switcher: its button, the search field, the first match. */
export async function switchElement(page, name) {
  // A list still closing from an earlier step would be toggled shut by a click: let it finish first.
  await page.locator(".sh-tabnav").waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
  await page.locator(".sh-doc-element").click();
  const field = page.getByRole("combobox", { name: "Find an element" });
  await field.waitFor();
  if (typeof name === "string") await field.fill(name);
  const option = page.locator(".sh-tabnav-row").filter({ hasText: name }).first();
  await option.click();
}

/** The element tabs' names, in order. */
export async function elementTabs(page) {
  // The classic strip shows every element. The navigator folds some groups and may sit in a folded dock, so its
  // list is read from the header's switcher, which always lists them all (grouped by kind, not document order).
  if ((await page.locator(".sh-etab").count()) > 0 || (await page.locator(".sh-doc-element").count()) === 0) {
    return (await page.locator(".tab").allInnerTexts()).map((t) => t.trim());
  }
  // Reading must not move the person's focus: it goes back where it was once the list closes.
  // Let focus a just-finished action schedules (a new element's content, two frames on) land first.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  await page.evaluate(() => (window.__e2eFocusBefore = document.activeElement));
  await page.locator(".sh-doc-element").click();
  const list = page.locator(".sh-tabnav-list");
  await list.waitFor();
  const names = (await list.locator(".sh-tabnav-name").allInnerTexts()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" }).catch(() => {});
  // The popover hands focus back to its button once its exit animation ends; restore after that.
  await page.waitForFunction(() => document.activeElement?.classList.contains("sh-doc-element"), null, { timeout: 1500 }).catch(() => {});
  await page.evaluate(() => {
    const el = window.__e2eFocusBefore;
    window.__e2eFocusBefore = null;
    if (!el || !el.isConnected || el === document.body) return;
    // The content region is focusable only for one visit (focus.ts): make it so again, the same way.
    if (el.matches("[data-sh-main]") && !el.hasAttribute("tabindex")) {
      el.tabIndex = -1;
      el.addEventListener("blur", () => el.removeAttribute("tabindex"), { once: true });
    }
    el.focus({ preventScroll: true });
  });
  return names;
}

/** Sets where elements are listed for the rest of the session: "navigator" (the default) or the classic "strip". */
export async function setElementList(page, where) {
  await page.evaluate((w) => {
    const key = "graphicad.pref.layout";
    const cur = JSON.parse(localStorage.getItem(key) || "{}");
    localStorage.setItem(key, JSON.stringify({ ...cur, elementTabs: w }));
  }, where);
  await page.reload();
}

/** The open element's name (the navigator's selected row, or the classic strip's selected tab). */
export async function activeElementTab(page) {
  // The header names the open element in either layout; the strip's selected tab is the older source.
  const header = page.locator(".sh-doc-element-name").first();
  if (await header.count()) return (await header.innerText()).trim();
  const tab = page.locator('.tab[aria-selected="true"]').first();
  return (await tab.innerText()).trim();
}

/** Waits until `test(names)` holds for the element tabs' names; returns the names it passed with. */
export async function waitElementTabs(page, test, { timeout = 10000, message = "the element tabs to change" } = {}) {
  let last = [];
  await waitUntil(async () => test((last = await elementTabs(page))), { timeout, message }).catch((e) => {
    throw new Error(`${e.message}; tabs: ${JSON.stringify(last)}`);
  });
  return last;
}

/** Right-clicks the element tab at `index` and chooses `item` ("Rename", "Duplicate", "Move left", "Move right", "Delete"). */
export async function elementTabMenu(page, index, item) {
  await page.locator(".tab").nth(index).click({ button: "right" });
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** Renames the element tab at `index` in place, from its context menu or with F2 (`via: "F2"`). */
export async function renameElementTab(page, index, name, { via = "menu" } = {}) {
  if (via === "F2") {
    await page.locator(".tab").nth(index).focus();
    await page.keyboard.press("F2");
  } else await elementTabMenu(page, index, "Rename");
  const field = page.getByRole("textbox", { name: "Tab name" });
  await field.fill(name);
  await page.keyboard.press("Enter");
  await field.waitFor({ state: "hidden" });
}

/** Adds an element tab: "Component", "Assembly", "Drawing", "Bill of materials", "OpenSCAD file". */
export async function addTab(page, kind) {
  // The "+" in the Document navigator's heading (or at the end of the classic strip) opens its menu on click.
  const add = page.getByRole("button", { name: /^Add (element|tab)$/ }).first();
  // A studio may fold its left dock (OpenSCAD beside an open panel); the header's switcher has the same menu.
  if (!(await add.isVisible().catch(() => false))) await page.locator(".sh-doc-element").click();
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  await page.getByRole("menuitem", { name: kind }).first().click();
}

/** Runs the first command-palette match for `query` (Ctrl+K, type, Enter). */
export async function palette(page, query) {
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder(/^Type a command/);
  await input.fill(query);
  await page.keyboard.press("Enter");
  await input.waitFor({ state: "hidden" });
}

/**
 * Header Export → `format` ("STEP", "STL", "PDF"…; part of the menu item's
 * name is enough). Saves the download to `<outDir>/<fileName>`; returns
 * { path, bytes }. Real clicks on the header's Export menu (C6, D-17).
 */
export async function headerExport(page, format, fileName) {
  const menu = headerExportButton(page);
  return download(page, async () => {
    await menu.click();
    await page.getByRole("menuitem", { name: format }).first().click();
  }, fileName);
}

/** The header's Export menu button (one that opens a menu, so a tab's own Export button is never taken for it). */
export function headerExportButton(page) {
  return page.locator("header").getByRole("button", { name: "Export", exact: true }).and(page.locator("[aria-haspopup]")).first();
}

/** The names of the header Export menu's items; the menu is closed again. */
export async function headerExportItems(page) {
  await headerExportButton(page).click();
  const items = page.getByRole("menuitem");
  await items.first().waitFor();
  const names = (await items.allInnerTexts()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  return names;
}

/**
 * Switches the theme live ("dark" or "light") from the header's account menu,
 * which local mode opens from Preferences (W1), so the page keeps its state.
 * Returns false when the page has no such menu.
 */
export async function chooseTheme(page, theme) {
  const trigger = page.locator("header").getByRole("button", { name: /^(Account|Preferences)$/ }).first();
  if (!(await trigger.isVisible().catch(() => false))) return false;
  await trigger.click();
  await menuRadio(page, "Theme", theme === "light" ? "Paper (light)" : "Graphite (dark)");
  await page.getByRole("menu").first().waitFor({ state: "hidden" }).catch(() => {});
  return true;
}

/**
 * Chooses radio `name` in an open menu, opening its submenu `submenu` first
 * when the radio is not shown at the top level (Round 2 moved the theme
 * choices into a "Theme" submenu, beside "Mouse navigation").
 */
export async function menuRadio(page, submenu, name) {
  const radio = page.getByRole("menuitemradio", { name, exact: true });
  if (!(await radio.isVisible().catch(() => false))) await page.getByRole("menuitem", { name: submenu, exact: true }).click();
  await radio.click();
}

/**
 * Answers the welcome dialog with a persona (its radio's name, such as
 * /Mechanical engineers/) and goes to Learn with "Browse Learn" (M3: the
 * dialog's own Start opens a lesson instead; see onboardingStart).
 */
export async function onboardingPick(page, pathway = /Mechanical engineers/) {
  await page.getByText("Welcome to Thrivima").waitFor({ timeout: 20000 });
  await page.getByRole("radio", { name: pathway }).first().check();
  await page.getByRole("button", { name: "Browse Learn" }).click();
  await page.getByRole("heading", { name: "Learn Thrivima" }).waitFor();
}

/** Opens the welcome dialog again (it shows once per browser). */
export async function reopenWelcome(page, url) {
  await page.goto(`${url}#/`);
  await evaluateSettled(page, (key) => localStorage.removeItem(key), ONBOARDED);
  await page.reload();
  await page.getByRole("dialog", { name: "Welcome to Thrivima" }).waitFor({ timeout: 20000 });
}

/**
 * Chooses persona `persona` ("beginner", "engineer" or "coder") in the open
 * welcome dialog and presses its recommended start. Returns the
 * recommendation's text and the primary button's label.
 */
export async function onboardingStart(page, persona = "beginner") {
  const dialog = page.getByRole("dialog", { name: "Welcome to Thrivima" });
  await dialog.locator(`[data-persona="${persona}"]`).check();
  const rec = (await dialog.locator(".sh-welcome-rec").innerText()).trim();
  const primary = dialog.locator(".ui-dialog-footer button, footer button").last();
  const label = (await primary.innerText()).trim();
  await primary.click();
  await page.locator(".lesson").first().waitFor({ timeout: 30000 });
  return { rec, label };
}

/** The coach mark's ring and the box of the control it points at (null when none shows). */
export async function coachMark(page, { timeout = 8000 } = {}) {
  const ring = page.locator(".sh-coach-ring").first();
  if (!(await ring.waitFor({ timeout }).then(() => true, () => false))) return null;
  await page.waitForTimeout(400);
  return ring.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const note = document.querySelector(".sh-coach-callout")?.textContent ?? "";
    return { ring: { x: r.left, y: r.top, w: r.width, h: r.height }, note };
  });
}

/** Whether `box` (a control's rect) lies inside the coach ring. */
export function ringAround(mark, box, slack = 1) {
  if (!mark || !box) return false;
  const r = mark.ring;
  return box.x >= r.x - slack && box.y >= r.y - slack && box.x + box.width <= r.x + r.w + slack && box.y + box.height <= r.y + r.h + slack;
}

/** The open Help panel's region in the dock, or null. */
export function helpPanel(page) {
  return page.locator('[data-dock-panel="help"]');
}

/** The Help panel's page heading (the topic's h1); with `name`, waits up to `timeout` for it and returns what shows. */
export async function helpHeading(page, name, { timeout = 8000 } = {}) {
  const h = helpPanel(page).locator("h1").first();
  const read = async () => ((await h.isVisible().catch(() => false)) ? (await h.innerText()).trim() : null);
  if (name) await waitUntil(async () => (await read()) === name, { timeout, message: `the Help panel at "${name}"` }).catch(() => {});
  else await h.waitFor({ timeout }).catch(() => {});
  return read();
}

/** Opens a tool page from the Learn sidebar ("Hole", "Fillet"…). */
export async function learnOpenTool(page, name) {
  const rows = page.locator(".learn-nav .list-row");
  const exact = rows.filter({ hasText: new RegExp(`^\\s*${escapeRe(name)}\\s*$`) });
  await ((await exact.count()) ? exact : rows.filter({ hasText: name })).first().click();
  await page.getByRole("heading", { name, exact: true }).first().waitFor();
}

/** Rows in the open Learn page's tables (a tool page's options table). */
export async function learnTableRows(page) {
  return page.locator(".md-table tbody tr").count();
}

export async function learnHome(page) {
  await page.getByRole("link", { name: "Learn home" }).first().click();
  await page.getByRole("heading", { name: "Learn Thrivima" }).waitFor();
}

/** Starts the first interactive lesson; it opens in a new document. */
export async function startFirstLesson(page) {
  await page.getByRole("button", { name: "Start lesson" }).first().click();
  await page.locator(".lesson").first().waitFor({ timeout: 20000 });
}

/** Completed lesson steps; with `atLeast`, waits up to `timeout` for that many. */
export async function lessonDoneCount(page, { atLeast = 0, timeout = 5000 } = {}) {
  const done = page.locator(".lesson li.done");
  if (atLeast > 0) await waitUntil(async () => (await done.count()) >= atLeast, { timeout, message: `${atLeast} completed lesson step(s)` }).catch(() => {});
  return done.count();
}

/** Signs out and returns to the sign-in form. */
export async function signOut(page, url) {
  await page.goto(`${url}#/`);
  // A request still in flight when the session ends comes back 401, a console
  // error that fails the run: let the dashboard's (projects, unread count…)
  // finish first. The goto usually changes only the hash, so
  // waitForLoadState("networkidle") would return at once.
  await networkQuiet(page, { timeout: 5000 }).catch((e) => process.stderr.write(`signOut: ${e.message}; signing out anyway\n`));
  const account = page.getByRole("button", { name: "Account", exact: true });
  const button = page.getByRole("button", { name: "Sign out" });
  if (await account.first().isVisible().catch(() => false)) {
    // The account menu (S4): signing out stops the page's requests before the session ends.
    await account.first().click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
  } else if (await button.first().isVisible().catch(() => false)) await button.first().click();
  else {
    await api(page, "POST", "/auth/logout");
    await page.reload();
  }
  await page.getByRole("button", { name: "Forgot password?" }).waitFor();
}

/** Requests a reset link from the sign-in form; returns the confirmation text. */
export async function forgotPassword(page, email) {
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  const status = page.getByRole("status").first();
  await status.waitFor();
  return status.innerText();
}

/**
 * Finds the reset link the server logged for `email` (no SMTP in dev),
 * sets `password` through the reset page and returns to the sign-in form.
 */
export async function resetPassword(page, url, { serverLog, email, password }) {
  const link = await resetLink(serverLog, email);
  // The server writes links for its --public-url, which may be another dev
  // server; the token is valid anywhere, so stay on the app under test.
  const token = new URL(link).searchParams.get("token");
  await page.goto(new URL(`reset-password?token=${encodeURIComponent(token)}`, url).href);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat it", { exact: true }).fill(password);
  // Go on only once the reset is confirmed: it ends every session, so a sign-in
  // that overtook it would be ended too. Today "Sign in" appears only then.
  const confirmed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/password-reset/confirm");
  await page.getByRole("button", { name: "Set password" }).click();
  const res = await confirmed;
  if (!res.ok()) throw new Error(`the password reset failed: ${res.status()} ${(await res.text()).slice(0, 200)}`);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Forgot password?" }).waitFor();
}

/** The newest reset link logged for `email`; other runs share the log, so match the address. */
export async function resetLink(serverLog, email, { timeout = 10000 } = {}) {
  const re = new RegExp(`email=${escapeRe(email)}\\s+link=(\\S+reset-password\\?token=\\S+)`, "g");
  return waitUntil(() => {
    const log = readFileSync(serverLog, "utf8").replace(/\x1b\[[0-9;]*m/g, "");
    return [...log.matchAll(re)].at(-1)?.[1];
  }, { timeout, interval: 250, message: `a reset link for ${email} in ${serverLog}` });
}

export async function signIn(page, email, password = PASSWORD) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await dashboard(page);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the open tab's model is framed (acceptance 5): the bounding box of
 * the model's blue pixels (the sample's steelblue enclosure) in the main
 * canvas stays clear of every edge. Returns the box and the canvas size.
 */
export async function modelFramed(page, { margin = 4 } = {}) {
  const canvas = await page.evaluateHandle(() => [...document.querySelectorAll("[data-sh-main] canvas")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]);
  const el = canvas.asElement();
  if (!el) return { framed: false, reason: "no canvas" };
  // Overlays above the canvas (a lesson's coach mark and checklist) are not the model.
  const hide = ".sh-coach, .lesson, .sh-follow";
  await page.evaluate((sel) => document.querySelectorAll(sel).forEach((e) => (e.style.visibility = "hidden")), hide);
  const png = await el.screenshot();
  await page.evaluate((sel) => document.querySelectorAll(sel).forEach((e) => (e.style.visibility = "")), hide);
  return page.evaluate(
    async ([b64, m]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, n = 0;
      for (let y = 0; y < c.height; y += 2) {
        for (let x = 0; x < c.width; x += 2) {
          const i = (y * c.width + x) * 4;
          const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
          if (b > 110 && b - r > 50 && gr > 70) {
            n++;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (n < 50) return { framed: false, reason: "no model pixels", n };
      const box = { minX, minY, maxX, maxY };
      const framed = minX > m && minY > m && maxX < c.width - 1 - m && maxY < c.height - 1 - m;
      return { framed, box, size: { w: c.width, h: c.height }, n };
    },
    [png.toString("base64"), margin],
  );
}
