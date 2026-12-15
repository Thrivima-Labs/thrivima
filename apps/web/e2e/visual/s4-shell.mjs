// S4 visual script (plan section 4.8, screenshots): the document shell in
// both themes. Works against today's UI too (states it lacks are skipped and
// listed), so main can be shot for a before/after pair.
//
//   node e2e/visual/s4-shell.mjs <url> <out> [--themes dark,light] [--sizes …]
//
// Writes <out>/s4-shell/NN-<name>-<theme>-<w>x<h>.png:
//   01 header and element tabs at 1920, 1440, 1366, 1280 and 1024 with 8 tabs
//   02 element tabs: the All tabs list, a tab's context menu, the Add tab menu, a rename
//   03 the dock open beside a feature dialog (1440 pushes, 1024 overlays)
//   04 the command palette: browsing, and "fil" in a Component
//   05 the account menu and the Preferences dialog
//   06 the home page: empty and with documents, cards or a list, a card's menu (1440, 1024, 820x1180)
//   07 Shared with me: a second account's list after the first shares a document (server mode)
//   08 the welcome dialog: as it opens, a persona chosen, and the lesson it opens with its coach mark
//   09 the Help panel in a document: F1's page and the help home
//   10 Learn: home, a tool page and a guide with links
//   11 sign-in, and its error state (server mode)
//   12 the splash (static and staged), a document that cannot be opened, an unknown address
//   13 the tablet layout, 820x1180 (document and home)
import { api, assert, newPage, step, watch } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import { capture, finishVisual, launchVisual, setSize, setTheme, visualArgs } from "./common.mjs";

const { url, themes } = visualArgs({ stream: "s4-shell" });
const HEADER_SIZES = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
];
const DESKTOP = { width: 1440, height: 900 };
const COMPACT = { width: 1024, height: 768 };
const TABLET = { width: 820, height: 1180 };

const { browser, context, page } = await launchVisual({ size: DESKTOP, label: "shell" });
const skipped = [];
const pause = (ms) => page.waitForTimeout(ms);

step("the home page before any document");
const { mode } = await shell.start(page, url, { name: "Ada Lovelace", prefix: "s4vis" });
for (const theme of themes) {
  await setTheme(page, theme);
  await page.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 20000 });
  await settle();
  await capture(page, 6, "home-empty");
}

step("a document with 8 tabs");
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);
await page.locator(".tab").first().waitFor({ timeout: 20000 });
await page.keyboard.press("Escape");
await renameDocument("Bracket assembly, rev B");
const kinds = mode === "server" ? ["Assembly", "Drawing", "Bill of materials", "Component", "OpenSCAD file", "Component"] : ["Component", "OpenSCAD file", "Component", "OpenSCAD file", "Component", "OpenSCAD file"];
for (const k of kinds) await shell.addTab(page, k);
const tabCount = await page.locator(".tab").count();
assert(tabCount >= 8, "the document has 8 tabs", tabCount);
const docUrl = page.url();

// 07: a second account that the document is shared with (server mode).
let bob = null;
if (mode === "server") {
  bob = await newPage(browser, { label: "bob", viewport: DESKTOP });
  const bobUser = await shell.register(bob, url, { name: "Bob Builder", prefix: "s4visbob" });
  const id = /#\/d\/([^/]+)/.exec(docUrl)?.[1];
  await api(page, "PUT", `/documents/${id}/permissions`, { email: bobUser.email, role: "editor" });
}

for (const theme of themes) {
  step(`theme ${theme}`);
  // Each pass ends on other pages (home, Learn): start again from the document.
  if (page.url() !== docUrl) await page.goto(docUrl);
  await page.locator(".tab").first().waitFor({ timeout: 20000 });
  await setTheme(page, theme);
  await page.locator(".tab").first().waitFor({ timeout: 20000 });
  await openFirstTab();

  step(`${theme}: 01 header at five widths`);
  for (const size of HEADER_SIZES) {
    await setSize(page, size);
    await settle();
    await capture(page, 1, "header");
  }

  step(`${theme}: 02 element tabs`);
  await setSize(page, COMPACT);
  await settle();
  const allTabs = page.getByRole("button", { name: "All tabs", exact: true });
  if (await allTabs.count()) {
    await allTabs.click();
    await page.getByRole("menu").first().waitFor();
    await pointerIntoMenu();
    await pause(250);
    await capture(page, 2, "tabs-all-tabs-list");
    await closeMenu();
  } else skipped.push("02 All tabs list (not in this UI)");
  const second = page.locator(".tab").nth(1);
  await second.click({ button: "right" });
  if (await page.getByRole("menuitem", { name: "Duplicate" }).waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await pause(250);
    await capture(page, 2, "tabs-context-menu");
    await closeMenu();
  } else skipped.push("02 tab context menu (not in this UI)");
  await openAddTab();
  await pointerIntoMenu();
  await pause(250);
  await capture(page, 2, "tabs-add-menu");
  await closeMenu();
  await page.mouse.move(400, 300);
  const firstTab = page.locator(".tab").first();
  await firstTab.focus();
  await page.keyboard.press("F2");
  if (await page.getByRole("textbox", { name: "Tab name" }).waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    // The Add tab button's tooltip (focus came back to it from its menu) fades out first.
    await pause(300);
    await capture(page, 2, "tabs-rename");
    await page.keyboard.press("Escape");
  } else skipped.push("02 tab rename (not in this UI)");

  step(`${theme}: 03 dock beside a feature dialog`);
  for (const size of [DESKTOP, COMPACT]) {
    await setSize(page, size);
    await openFirstTab();
    await openDockPanel(mode === "server" ? "Comments" : "Versions & history");
    await page.getByRole("button", { name: "Extrude", exact: true }).first().click();
    await page.getByRole("button", { name: "Done", exact: true }).first().waitFor();
    await settle();
    await capture(page, 3, "dock-and-feature-dialog");
    // Close the dock first: below 1280 px it lies over the canvas, where the dialog floats.
    await page.getByRole("button", { name: "Close panel", exact: true }).first().click().catch(() => {});
    await page.getByRole("button", { name: "Cancel", exact: true }).first().click({ timeout: 5000 }).catch(() => {});
    await pause(300);
  }

  step(`${theme}: 04 palette`);
  await setSize(page, DESKTOP);
  await openFirstTab();
  await page.keyboard.press("Control+k");
  if (await page.locator("[cmdk-input]").waitFor({ timeout: 4000 }).then(() => true, () => false)) {
    await pause(300);
    await capture(page, 4, "palette-browse");
    await page.locator("[cmdk-input]").fill("fil");
    await pause(300);
    await capture(page, 4, "palette-fil");
    await page.keyboard.press("Escape");
  } else skipped.push("04 palette (no cmdk palette in this UI)");

  step(`${theme}: 05 account menu and Preferences`);
  const account = page.locator("header").getByRole("button", { name: /^(Account|Preferences)$/ }).first();
  await account.click();
  await pointerIntoMenu();
  await pause(250);
  await capture(page, 5, "account-menu");
  const prefsItem = page.getByRole("menuitem", { name: "Preferences…" });
  if (await prefsItem.isVisible().catch(() => false)) {
    await prefsItem.click();
    await page.getByRole("dialog", { name: "Preferences" }).waitFor();
    await pause(300);
    await capture(page, 5, "preferences");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Preferences" }).waitFor({ state: "hidden" });
  } else {
    await closeMenu();
    skipped.push("05 Preferences dialog (not in this UI)");
  }

  step(`${theme}: 09 Help panel`);
  await openFirstTab();
  await page.keyboard.press("Escape");
  await page.locator("body").press("F1");
  if (await shell.helpPanel(page).waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    await shell.helpHeading(page);
    await settle();
    await capture(page, 9, "help-panel-f1");
    const back = shell.helpPanel(page).getByRole("button", { name: "Back", exact: true });
    if (await back.count()) {
      await back.click();
      await shell.helpPanel(page).getByRole("heading", { name: /^Help for this/ }).waitFor({ timeout: 5000 }).catch(() => {});
      await page.mouse.move(400, 300);
      await settle();
      await capture(page, 9, "help-panel-home");
    }
    await page.getByRole("button", { name: "Close panel", exact: true }).first().click().catch(() => {});
  } else skipped.push("09 Help panel (F1 opens no panel in this UI)");

  step(`${theme}: 13 tablet`);
  await setSize(page, TABLET);
  await openFirstTab();
  await settle();
  await capture(page, 13, "tablet-document");
  await setSize(page, DESKTOP);

  step(`${theme}: 06 home with documents`);
  await page.goto(`${url}#/`);
  await page.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 20000 });
  for (const size of [DESKTOP, COMPACT, TABLET]) {
    await setSize(page, size);
    await settle();
    await capture(page, size === TABLET ? 13 : 6, size === TABLET ? "tablet-home" : "home");
  }
  await setSize(page, DESKTOP);
  const card = page.locator(".sh-card").first();
  if (await card.count()) {
    const box = await card.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 50, { button: "right" });
    await page.getByRole("menu").first().waitFor({ timeout: 3000 }).catch(() => {});
    await pause(250);
    await capture(page, 6, "home-card-menu");
    await closeMenu();
    const list = page.getByRole("radio", { name: "List" });
    if (await list.count()) {
      await list.click();
      await settle();
      await capture(page, 6, "home-list");
      await page.getByRole("radio", { name: "Cards" }).click();
    }
  } else skipped.push("06 home card menu (no cards in this UI)");

  if (bob) {
    step(`${theme}: 07 Shared with me`);
    await bob.goto(`${url}#/`);
    await setTheme(bob, theme);
    await bob.getByRole("button", { name: "Shared with me" }).click();
    await bob.locator(".sh-card").first().waitFor({ timeout: 15000 }).catch(() => skipped.push("07 Shared with me (no card)"));
    await bob.mouse.move(10, 10);
    await bob.waitForTimeout(600);
    await capture(bob, 7, "shared-with-me");
  }

  step(`${theme}: 08 welcome`);
  await page.evaluate(() => localStorage.removeItem("graphicad.onboarded"));
  await page.reload();
  if (await page.getByRole("dialog", { name: "Welcome to Thrivima" }).waitFor({ timeout: 8000 }).then(() => true, () => false)) {
    await settle();
    await capture(page, 8, "welcome");
    const persona = page.locator('[data-persona="beginner"]');
    if (await persona.count()) {
      await persona.check();
      await page.mouse.move(10, 10);
      await settle();
      await capture(page, 8, "welcome-beginner");
      await page.getByRole("dialog", { name: "Welcome to Thrivima" }).locator(".ui-dialog-footer button").last().click();
      if (await page.locator(".lesson").first().waitFor({ timeout: 30000 }).then(() => true, () => false)) {
        await page.locator(".sh-coach-ring").first().waitFor({ timeout: 8000 }).catch(() => skipped.push("08 coach mark (none shown)"));
        await page.waitForTimeout(1500);
        await capture(page, 8, "lesson-coach-mark");
      } else skipped.push("08 lesson (the welcome opened none)");
      await page.goto(`${url}#/`);
    } else await page.keyboard.press("Escape");
  } else skipped.push("08 welcome (not shown in this mode)");
  await page.evaluate(() => localStorage.setItem("graphicad.onboarded", "1"));

  step(`${theme}: 10 Learn`);
  await page.goto(`${url}#/learn`);
  await page.getByRole("heading", { name: "Learn Thrivima" }).waitFor({ timeout: 15000 });
  await settle();
  await capture(page, 10, "learn-home");
  await page.goto(`${url}#/learn/tool:hole`);
  await page.getByRole("heading", { name: "Hole", exact: true }).waitFor({ timeout: 15000 });
  await settle();
  await capture(page, 10, "learn-hole");
  await page.goto(`${url}#/learn/guide:basics`);
  await page.getByRole("heading", { name: "Thrivima in 5 minutes", exact: true }).waitFor({ timeout: 15000 });
  await settle();
  await capture(page, 10, "learn-guide");

  if (mode === "server") {
    step(`${theme}: 11 sign-in`);
    await signInShots(theme);
  }

  step(`${theme}: 12 splash and not-found`);
  await splashes(theme);
  await notFound("document", `${url}#/d/${mode === "server" ? "00000000-0000-4000-8000-000000000000" : "local-missing"}`);
  await notFound("unknown-address", `${url}#/no-such-page`);
}

await finishVisual(browser, { mode, skipped });

// ---------------------------------------------------------------- helpers

/** Esc, then wait until the menu has animated out: closing hands focus back to its trigger. */
async function closeMenu() {
  await page.keyboard.press("Escape");
  await page.getByRole("menu").first().waitFor({ state: "hidden" }).catch(() => {});
  await pause(150);
}

/**
 * A user heads into a menu once it opens. A pointer left resting on the
 * trigger can still pop the trigger's tooltip over the menu (reported to S0).
 */
async function pointerIntoMenu() {
  const menu = page.getByRole("menu").first();
  if (!(await menu.waitFor({ timeout: 2000 }).then(() => true, () => false))) return;
  const box = await menu.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + 2, { steps: 4 });
}

async function settle() {
  await page.evaluate(() => document.fonts.ready);
  await pause(500);
}

async function renameDocument(name) {
  const view = page.locator(".sh-doc-name .ui-inline-edit-view");
  const field = page.getByRole("textbox", { name: "Document name" });
  // Today's local header shows the name in a read-only field.
  if ((await field.count()) && !(await field.first().isEditable())) return skipped.push("document rename (read-only in this UI)");
  if (!(await field.count())) {
    if (!(await view.waitFor({ timeout: 5000 }).then(() => true, () => false))) return skipped.push("document rename (not in this UI)");
    await view.click();
  }
  await field.fill(name);
  await page.keyboard.press("Enter");
}

async function openFirstTab() {
  await page.locator(".tab").first().click();
  await pause(300);
}

async function openAddTab() {
  const add = page.getByRole("button", { name: /^Add (element|tab)$/ }).first();
  // Today's menu opens on hover; the redesigned one on click.
  if ((await add.getAttribute("aria-haspopup")) == null) await add.hover();
  else await add.click();
}

async function openDockPanel(name) {
  const button = page.getByRole("button", { name, exact: true }).first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await page.getByRole("region", { name, exact: true }).waitFor();
}

/** The static splash (no JS yet) and the staged one (the kernel still loading), each in a page of its own. */
async function splashes() {
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  for (const [name, routeGlob, stage] of [
    ["splash-before-js", /\/src\/main\.tsx|\/assets\/index-[^/]*\.js/, null],
    // The WASM fetch itself, not the `?url` module that only names it.
    ["splash-loading-kernel", (u) => /gc_wasm_bg[^/]*\.wasm$/.test(new URL(u).pathname) && !new URL(u).search, "Loading geometry kernel"],
  ]) {
    const p = await context.newPage();
    watch(p, { label: name });
    await p.setViewportSize(DESKTOP);
    await p.emulateMedia({ colorScheme: theme === "light" ? "light" : "dark" });
    let release;
    const held = new Promise((r) => (release = r));
    await p.route(routeGlob, async (r) => {
      await held;
      await r.continue().catch(() => {});
    });
    // Only a document waits for the kernel (the dashboard paints without it), so the staged splash opens one.
    await p.goto(`${url}#/${stage ? "d/kernel-stage" : ""}`, { waitUntil: "commit" });
    await p.locator(".sh-splash, .splash").first().waitFor({ timeout: 15000 }).catch(() => {});
    if (stage) await p.getByText(stage).first().waitFor({ timeout: 15000 }).catch(() => skipped.push(`12 ${name}: no "${stage}" stage in this UI`));
    await p.waitForTimeout(400);
    await capture(p, 12, name);
    // Closed before the held request goes on: the made-up document is never asked for.
    await p.close();
    release();
  }
}

/** Sign-in in a context with no session: the form, then a wrong password. */
async function signInShots(theme) {
  const ctx = await browser.newContext({ viewport: DESKTOP });
  const p = await ctx.newPage();
  // The sign-in page asks who is signed in first (401); a wrong password answers 401 too.
  watch(p, { label: `sign-in-${theme}`, allowConsole: [/status of 401/] });
  await p.emulateMedia({ colorScheme: theme });
  await p.goto(`${url}#/`);
  await p.evaluate((t) => localStorage.setItem("graphicad.pref.theme", JSON.stringify(t)), theme);
  await p.reload();
  await p.getByRole("button", { name: "Forgot password?" }).waitFor({ timeout: 15000 });
  await p.waitForTimeout(400);
  await capture(p, 11, "sign-in");
  await p.getByLabel("Email", { exact: true }).fill("nobody@example.com");
  await p.getByLabel("Password", { exact: true }).fill("not the password");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.getByText(/no thrivima account|don't match|didn't/i).first().waitFor({ timeout: 8000 }).catch(() => skipped.push("11 sign-in error (no message)"));
  await p.waitForTimeout(300);
  await capture(p, 11, "sign-in-error");
  await ctx.close();
}

/** A page of its own: the 404 a missing document answers is expected here. */
async function notFound(name, address) {
  const p = await context.newPage();
  watch(p, { label: `not-found-${name}`, allowConsole: [/status of 404/] });
  await p.setViewportSize(DESKTOP);
  await p.goto(address);
  await p.getByText(/can't be opened|isn't in this browser|nothing at this address|not found/i).first().waitFor({ timeout: 20000 }).catch(() => skipped.push(`12 not-found ${name}: no message in this UI`));
  await p.waitForTimeout(400);
  await capture(p, 12, `not-found-${name}`);
  await p.close();
}
