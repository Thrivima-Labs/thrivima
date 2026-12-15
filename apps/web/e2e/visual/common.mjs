// Visual screenshot harness (owner S0). Every stream's visual script
// (e2e/visual/s<n>-<area>.mjs) writes
//   $OUT/<stream>/NN-<name>-<theme>-<w>x<h>.png
// so sets shot before and after a change line up file for file. Pages are
// watched like e2e pages: page errors, console errors and external requests
// fail the run.
//
//   node e2e/visual/s1-viewport.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768,820x1180|all]
//
// Pattern: navigate, setTheme, build the state, then capture at each size.
// setTheme may reload the page, and shell.freshLocal clears the stored theme,
// so build state after choosing the theme.
import { basename, join } from "node:path";
import { args as e2eArgs, finish, launch } from "../lib/common.mjs";
import { chooseTheme } from "../lib/shell.mjs";

export const SIZES = {
  desktop: { width: 1440, height: 900 },
  compact: { width: 1024, height: 768 },
  tablet: { width: 820, height: 1180 },
};
export const THEMES = ["dark", "light"];

// Today's preference key (S4 owns prefs; update here if it moves).
const THEME_PREF = "graphicad.pref.theme";

const state = { out: null, stream: null, files: [] };

/**
 * Parses `<url> <out> [--themes a,b] [--sizes WxH,…|all]`. Images go to
 * `<out>/<stream>/`; the stream defaults to the script name ("s1-viewport").
 */
export function visualArgs({ stream } = {}, argv = process.argv.slice(2)) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([^=]+)(?:=(.*))?$/);
    if (m) flags[m[1]] = m[2] ?? argv[++i];
    else positional.push(argv[i]);
  }
  state.stream = stream ?? basename(process.argv[1] ?? "visual", ".mjs");
  const [url, out = "e2e-out/visual"] = positional;
  const { url: base, out: dir } = e2eArgs([url, join(out, state.stream)]);
  state.out = dir;
  const themes = flags.themes ? flags.themes.split(",").map((t) => t.trim()) : THEMES;
  for (const t of themes) if (!THEMES.includes(t)) throw new Error(`unknown theme "${t}"`);
  const sizes = !flags.sizes ? [SIZES.desktop] : flags.sizes === "all" ? Object.values(SIZES) : flags.sizes.split(",").map(parseSize);
  return { url: base, out: dir, stream: state.stream, themes, sizes };
}

/** Starts the browser with one watched page at `size`. */
export async function launchVisual({ size = SIZES.desktop, label } = {}) {
  return launch({ viewport: size, label });
}

export function parseSize(s) {
  if (SIZES[s]) return SIZES[s];
  const m = String(s).match(/^(\d+)x(\d+)$/);
  if (!m) throw new Error(`size "${s}" is not WxH`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** "dark" or "light", read from the DOM: Paper sets data-theme="light", Graphite is the default. */
export async function currentTheme(page) {
  return (await page.evaluate(() => document.documentElement.dataset.theme)) === "light" ? "light" : "dark";
}

/**
 * Switches the app theme, live when the page offers a way, so its state
 * (an open document, a walk through the app) survives: the header's theme
 * menu (Account, or Preferences in local mode), then the gallery's theme
 * button. Without either, the stored preference is set and the page reloads.
 * prefers-color-scheme follows too, for the System theme. Call after the
 * first navigation: the preference lives in the app's origin.
 */
export async function setTheme(page, theme) {
  if (!THEMES.includes(theme)) throw new Error(`unknown theme "${theme}"`);
  await page.emulateMedia({ colorScheme: theme });
  if ((await currentTheme(page)) === theme) return theme;
  if (!(await chooseTheme(page, theme).catch(() => false)) || (await currentTheme(page)) !== theme) {
    const galleryToggle = page.getByRole("button", { name: /^Theme: (Graphite|Paper)$/ }).first();
    if (await galleryToggle.isVisible().catch(() => false)) await galleryToggle.click();
  }
  if ((await currentTheme(page)) !== theme) {
    await page.evaluate(([k, t]) => localStorage.setItem(k, JSON.stringify(t)), [THEME_PREF, theme]);
    await page.reload();
    await page.waitForLoadState("load");
  }
  const now = await currentTheme(page);
  if (now !== theme) throw new Error(`theme is still "${now}" after switching to "${theme}"`);
  // Theme changes repaint the canvas on its next frame.
  await page.waitForTimeout(300);
  return theme;
}

/** Resizes the viewport and lets resize observers and the canvas settle. */
export async function setSize(page, size) {
  await page.setViewportSize(size);
  await page.waitForTimeout(400);
}

/** Captures `NN-<name>-<theme>-<w>x<h>.png`; theme and size are read from the page, so names never lie. */
export async function capture(page, nn, name, opts = {}) {
  const theme = await currentTheme(page);
  const { width, height } = page.viewportSize();
  const file = `${String(nn).padStart(2, "0")}-${slug(name)}-${theme}-${width}x${height}.png`;
  const path = join(state.out ?? visualArgs().out, file);
  await page.screenshot({ path, ...opts });
  state.files.push(file);
  return path;
}

/** Runs `fn(theme)` once per theme. */
export async function forEachTheme(page, themes, fn) {
  for (const theme of themes) {
    await setTheme(page, theme);
    await fn(theme);
  }
}

/** Runs `fn(size)` once per size, then restores the original size. */
export async function forEachSize(page, sizes, fn) {
  const before = page.viewportSize();
  for (const size of sizes) {
    await setSize(page, size);
    await fn(size);
  }
  await setSize(page, before);
}

/** Ends the run like e2e `finish`, listing the images written. */
export async function finishVisual(browser, result = {}) {
  return finish(browser, { stream: state.stream, dir: state.out, images: state.files, ...result });
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
