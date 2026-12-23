// Mobile and tablet helpers (ui/mobile): the sizes we hold the workspace to,
// a document with one of every element, the surfaces a person visits, and
// what we measure on each (overflow, boxes wider than the screen, small tap
// targets, buttons that only show on hover, how much of the model is in view).
import { createRequire } from "node:module";
import { waitUntil } from "./common.mjs";
import * as shell from "./shell.mjs";
import * as ps from "./partstudio.mjs";
import * as sk from "./sketch.mjs";
import * as vp from "./viewport.mjs";
import * as dt from "./datatabs.mjs";
import * as pc from "./phoneChat.mjs";

const { devices } = createRequire(import.meta.url)("playwright");

/** Playwright's device descriptors, run in Chrome (the suite's browser), plus the desktop control. */
export const SIZES = {
  // Playwright's iPhone 13 is 390 × 664 CSS px visible (the 390 × 844 screen less Safari's bars), and 750 × 342 on its side.
  phone: { ...devices["iPhone 13"], label: "390x664 phone" },
  "phone-landscape": { ...devices["iPhone 13 landscape"], label: "750x342 phone landscape" },
  tablet: { ...devices["iPad Mini"], label: "768x1024 tablet" },
  "tablet-landscape": { ...devices["iPad Mini landscape"], label: "1024x768 tablet landscape" },
  desktop: { viewport: { width: 1440, height: 900 }, label: "1440x900 desktop" },
};

/** Context options for a size: the descriptor without its WebKit user agent (Chrome runs it). */
export function contextFor(size) {
  // eslint-disable-next-line no-unused-vars
  const { label, userAgent, defaultBrowserType, ...rest } = SIZES[size];
  return rest;
}

/** Context options that also start the app in `theme` ("dark" or "light"), read before first paint. */
export function themed(theme) {
  // Init scripts also run in about:blank (each visit starts there), where storage is off limits.
  return (context) =>
    context.addInitScript((t) => {
      if (!location.protocol.startsWith("http")) return;
      localStorage.setItem("graphicad.pref.theme", JSON.stringify(t));
      // Without the mark a phone takes "dark" for the old default and shows its own setting (shell/prefs.ts).
      localStorage.setItem("graphicad.pref.themeChosen", "true");
    }, theme);
}

/**
 * A document with a part (a 300 × 200 sketch, extruded), an Assembly with two
 * instances, a BOM, a Drawing and a Manufacture tab. Built through the desktop
 * UI, which other suites already cover; returns the document and tab ids.
 */
export async function buildDocument(page) {
  const doc = await shell.newDocument(page);
  await shell.waitLive(page);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });

  await shell.addTab(page, "Assembly");
  await dt.assemblyInsert(page, "Part 1");
  await dt.assemblyInsert(page, "Part 1");

  await shell.addTab(page, "Bill of materials");
  await page.locator(".bom-table tbody tr").first().waitFor({ timeout: 20000 });

  await shell.addTab(page, "Drawing");
  await dt.createDrawing(page);

  await shell.addTab(page, "Manufacture");
  await page.getByRole("toolbar", { name: "Manufacture tools" }).waitFor({ timeout: 20000 });

  const tabs = await page.locator(".tab[data-tab-id]").evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("data-tab-id"), name: e.innerText.trim() })));
  const find = (re) => tabs.find((t) => re.test(t.name))?.id;
  return { doc, tabs: { studio: find(/Component/), assembly: find(/Assembly/), bom: find(/Bill|BOM/), drawing: find(/Drawing/), cam: find(/Manufactur/) } };
}

export const tabUrl = (url, made, tab) => `${url}#/d/${made.doc}/main/${made.tabs[tab]}`;

/** A fresh load: a hash change alone keeps the last surface's panels and modes. */
export async function load(page, to) {
  await page.goto("about:blank");
  await page.goto(to);
}

export async function openTab(page, url, made, tab) {
  await load(page, tabUrl(url, made, tab));
  await page.locator(".conn.live").first().waitFor({ timeout: 20000 }).catch(() => {});
}

export async function studioReady(page) {
  await page.locator(".viewport canvas").first().waitFor({ timeout: 30000 });
  await ps.waitIdle(page).catch(() => {});
  await page.waitForTimeout(600);
}

/**
 * Opens a panel. On a phone through the chat bar's Tools sheet (there is no
 * rail); elsewhere by its rail button, or the palette when the rail has none.
 */
export async function openPanel(page, label, palette = label) {
  if (await pc.isPhone(page)) {
    await pc.runTool(page, label);
  } else {
    const button = page.locator(`[data-dock-button$=":${label}"], [data-dock-button]`).filter({ has: page.locator(`[aria-label="${label}"]`) });
    const byName = page.getByRole("button", { name: label, exact: true }).first();
    if (await byName.isVisible().catch(() => false)) {
      if ((await byName.getAttribute("aria-expanded")) !== "true") await byName.click();
    } else if (await button.count()) await button.first().click();
    else await shell.palette(page, palette);
  }
  await page.locator("[data-dock-panel]").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
}

/**
 * A feature row of the tree by its name ("Sketch 1"). Rows are named for what
 * they show, which starts with the rebuild step when the tree numbers them
 * ("1 Sketch 1, under-defined"), so the row's text cannot be matched from its start.
 */
export function treeRow(page, name) {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page.locator(".tree").getByRole("treeitem", { name: new RegExp(`^(\\d+ )?${n}(,|$)`) }).first();
}

/** Shows the Component's tree (a sheet on phones) unless `row` is already on screen. */
export async function showTree(page, row) {
  if (row && (await row.isVisible().catch(() => false))) return;
  // A phone's pill says "Steps"; the folded rail of a wider window has the long name.
  await page.getByRole("button", { name: /^(Steps|Show Features and parts)$/ }).first().click();
  await page.locator(".tree").first().waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(400);
}

/**
 * The surfaces, each opened from a fresh navigation. `how` notes anything a
 * person had to do differently at this size (none when it worked as on a desktop).
 */
export const SURFACES = {
  dashboard: async (page, url) => {
    await load(page, `${url}#/`);
    // A phone's dashboard leads with "What do you want to make?" (mobile-chat §4.8).
    await page.getByRole("button", { name: /^New (document|part)$/ }).or(page.getByText("What do you want to make?")).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
  },
  partstudio: async (page, url, made) => {
    await openTab(page, url, made, "studio");
    await studioReady(page);
  },
  sketch: async (page, url, made) => {
    await openTab(page, url, made, "studio");
    await studioReady(page);
    const row = treeRow(page, "Sketch 1");
    await showTree(page, row);
    await row.dblclick();
    await sk.waitSketch(page);
    await page.waitForTimeout(600);
  },
  dfm: async (page, url, made) => {
    await openTab(page, url, made, "studio");
    await studioReady(page);
    // A phone has no keyboard for the palette: the Tools sheet lists the panel (its Check section and Panels).
    if (await pc.isPhone(page)) await pc.runTool(page, /^(Check )?manufacturability$/i);
    else await shell.palette(page, "Check manufacturability");
    await page.locator("[data-dock-panel]").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1500);
  },
  assistant: async (page, url, made) => {
    await openTab(page, url, made, "studio");
    await studioReady(page);
    if (await pc.isPhone(page)) {
      // The phone's Assistant is the chat bar; expanded, it is the chat sheet (never a dock panel).
      if (!(await pc.waitBar(page))) throw new Error("no chat bar with a message box on the phone");
      if ((await pc.barState(page))?.state !== "expanded" && !(await pc.expand(page))) throw new Error("Show chat did not expand the chat");
    } else {
      await shell.palette(page, "Assistant");
      await page.locator("[data-dock-panel]").first().waitFor({ timeout: 15000 });
    }
    await page.waitForTimeout(600);
  },
  versions: async (page, url, made) => {
    await openTab(page, url, made, "studio");
    await studioReady(page);
    await openPanel(page, "Versions & history", "Versions");
  },
  assembly: async (page, url, made) => {
    await openTab(page, url, made, "assembly");
    await page.locator(".viewport canvas").first().waitFor({ timeout: 30000 });
    // The Assembly registers its own Assistant once loaded: on a phone, until its message box is in the bar.
    if (await pc.isPhone(page)) await pc.waitBar(page, { timeout: 20000 });
    await page.waitForTimeout(1500);
  },
  bom: async (page, url, made) => {
    await openTab(page, url, made, "bom");
    await page.locator(".bom-table tbody tr, .bom-cards [data-bom-card]").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
  },
  drawing: async (page, url, made) => {
    await openTab(page, url, made, "drawing");
    await waitUntil(async () => !/Computing/.test(await dt.drawingStatus(page).catch(() => "Computing")), { timeout: 30000, message: "hidden-line views" }).catch(() => {});
    await page.waitForTimeout(800);
  },
  cam: async (page, url, made) => {
    await openTab(page, url, made, "cam");
    await page.getByRole("toolbar", { name: "Manufacture tools" }).waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
  },
};

/**
 * What a phone user meets on the page now: the document's sideways overflow;
 * boxes that run past the screen edge with nothing to scroll them back
 * (outermost only); boxes wider than the screen; tap targets under 44 and
 * under 40 px; buttons that only appear on hover; numeric fields without a
 * numeric keypad; and how much of the 3D view is uncovered.
 */
export function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const de = document.documentElement;
    const name = (el) => {
      const cls = [...el.classList].slice(0, 2).join(".");
      const label = el.getAttribute("aria-label") || el.getAttribute("title") || (el.innerText || "").trim().split("\n")[0];
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}${label ? ` "${label.slice(0, 28)}"` : ""}`;
    };
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return null;
      return r;
    };
    // The part of a box its scrolling or clipping ancestors leave showing (the body and page excluded: the screen is the question).
    const clip = (el, r) => {
      let x0 = r.left, x1 = r.right, y0 = r.top, y1 = r.bottom;
      let scrolls = false;
      for (let a = el.parentElement; a && a !== document.body && a !== de; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== "visible") {
          const ar = a.getBoundingClientRect();
          x0 = Math.max(x0, ar.left);
          x1 = Math.min(x1, ar.right);
          if (cs.overflowX === "auto" || cs.overflowX === "scroll") scrolls = true;
        }
        if (cs.overflowY !== "visible") {
          const ar = a.getBoundingClientRect();
          y0 = Math.max(y0, ar.top);
          y1 = Math.min(y1, ar.bottom);
          if (cs.overflowY === "auto" || cs.overflowY === "scroll") scrolls = true;
        }
      }
      return { x0, x1, y0, y1, scrolls };
    };
    const opacity = (el) => {
      let o = 1;
      for (let a = el; a && a !== de; a = a.parentElement) o *= Number(getComputedStyle(a).opacity);
      return o;
    };
    // What a finger can hit: the box, grown by an absolutely placed ::before/::after hit pad, a checkbox's whole label or a field's frame.
    const hitBox = (el, r) => {
      let w = r.width, h = r.height;
      for (const pseudo of ["::before", "::after"]) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content === "none" || ps.position !== "absolute" || ps.pointerEvents === "none") continue;
        const grow = (v) => Math.max(0, -parseFloat(v) || 0);
        w = Math.max(w, r.width + grow(ps.left) + grow(ps.right));
        h = Math.max(h, r.height + grow(ps.top) + grow(ps.bottom));
      }
      // A checkbox's label, or a kit field's frame (Input focuses its field on a press anywhere in it).
      const label = el.tagName === "INPUT" ? (/checkbox|radio/.test(el.type) ? el.closest("label") : el.closest(".ui-input")) : null;
      if (label) {
        const lr = label.getBoundingClientRect();
        w = Math.max(w, lr.width);
        h = Math.max(h, lr.height);
      }
      return { width: w, height: h };
    };
    const all = [...document.body.querySelectorAll("*")].filter((el) => !el.closest("svg") || el.tagName.toLowerCase() === "svg");
    const off = new Set();
    let wide = 0;
    const wideList = [];
    for (const el of all) {
      const r = shown(el);
      if (!r) continue;
      // Visually hidden (sr-only, clip-path) boxes are not on screen whatever their width.
      const hidden = (() => {
        for (let a = el; a && a !== de; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.clipPath && cs.clipPath !== "none") return true;
          if (a !== el && a.getBoundingClientRect().width <= 2) return true;
        }
        return false;
      })();
      if (r.width > vw + 1 && !hidden && clip(el, r).x1 - clip(el, r).x0 > vw + 1) {
        wide++;
        if (wideList.length < 6) wideList.push(name(el));
      }
      const c = clip(el, r);
      if (c.x1 <= c.x0 || c.y1 <= c.y0) continue;
      if (c.x1 > vw + 1 || c.x0 < -1 || c.y1 > vh + 1) off.add(el);
    }
    const outer = [...off].filter((el) => !off.has(el.parentElement));
    const TARGETS = "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=checkbox], [role=radio], [role=switch], [role=option], [role=treeitem], [role=slider], [role=separator][tabindex]";
    let targets = 0, under44 = 0, under40 = 0, hoverOnly = 0, clipped = 0;
    const small = [];
    const clippedList = [];
    const near = [];
    const boxes = [];
    for (const el of document.querySelectorAll(TARGETS)) {
      const r = shown(el);
      if (!r) continue;
      const c = clip(el, r);
      if (c.x1 - c.x0 < 1 || c.y1 - c.y0 < 1 || c.x1 < 0 || c.y1 < 0 || c.x0 > vw || c.y0 > vh) continue;
      if (getComputedStyle(el).pointerEvents === "none") continue;
      // Hidden native inputs under a styled control (checkbox, radio, switch) are not what the finger hits.
      if (el.tagName === "INPUT" && /checkbox|radio/.test(el.type) && opacity(el) < 0.05) continue;
      if (opacity(el) < 0.05) {
        hoverOnly++;
        continue;
      }
      // Covered by something else (a sheet over a canvas island): not visible, so not a target now.
      const cx = (Math.max(c.x0, 0) + Math.min(c.x1, vw)) / 2, cy = (Math.max(c.y0, 0) + Math.min(c.y1, vh)) / 2;
      const top = document.elementFromPoint(cx, cy);
      if (top && top !== el && !el.contains(top) && !top.contains(el) && !(el.tagName === "INPUT" && el.closest("label")?.contains(top))) continue;
      targets++;
      // Cut off by a container that does not scroll: under 60 % of the control shows.
      const seen = Math.max(0, Math.min(c.x1, vw) - Math.max(c.x0, 0)) * Math.max(0, Math.min(c.y1, vh) - Math.max(c.y0, 0));
      if (!c.scrolls && seen < 0.6 * r.width * r.height) {
        clipped++;
        if (clippedList.length < 6) clippedList.push(name(el));
      }
      // The part of it on screen: a tab scrolled under the + button is not drawn there.
      boxes.push({ el, r: { left: Math.max(c.x0, 0), right: Math.min(c.x1, vw), top: Math.max(c.y0, 0), bottom: Math.min(c.y1, vh), get width() { return this.right - this.left; }, get height() { return this.bottom - this.top; } } });
      const hit = hitBox(el, r);
      if (hit.width < 44 || hit.height < 44) {
        under44++;
        if (near.length < 60 && hit.width >= 40 && hit.height >= 40) near.push(`${name(el)} ${Math.round(hit.width)}×${Math.round(hit.height)}`);
      }
      if (hit.width < 40 || hit.height < 40) {
        under40++;
        if (small.length < 40) small.push(`${name(el)} ${Math.round(hit.width)}×${Math.round(hit.height)}`);
      }
    }
    // Controls drawn over each other: a quarter of the smaller one covered, neither inside the other.
    let overlaps = 0;
    const overlapList = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w <= 0 || h <= 0) continue;
        const small = Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
        if (w * h < 0.25 * small) continue;
        overlaps++;
        if (overlapList.length < 6) overlapList.push(`${name(a.el)} / ${name(b.el)}`);
      }
    }
    const numeric = [...document.querySelectorAll("input")].filter((el) => shown(el) && (el.type === "number" || el.classList.contains("num") || el.closest(".ui-number, .ps-expr, .ui-expr")));
    const noKeypad = numeric.filter((el) => !/decimal|numeric/.test(el.inputMode || "") && el.type !== "number").length;
    const tinyFont = [...document.querySelectorAll("input, textarea, select")].filter((el) => shown(el) && parseFloat(getComputedStyle(el).fontSize) < 16).length;
    // How much of the screen shows the model: grid samples whose top element is the 3D canvas.
    const canvas = document.querySelector(".viewport canvas");
    let model = null;
    if (canvas) {
      let hit = 0, n = 0;
      for (let y = 4; y < vh; y += 12) {
        for (let x = 4; x < vw; x += 12) {
          n++;
          if (document.elementFromPoint(x, y) === canvas) hit++;
        }
      }
      model = +(hit / n).toFixed(3);
    }
    return {
      vw,
      vh,
      docOverflowX: Math.max(de.scrollWidth, document.body.scrollWidth) - de.clientWidth,
      offscreen: outer.length,
      offscreenList: outer.slice(0, 6).map(name),
      wide,
      wideList,
      targets,
      under44,
      under40,
      small,
      near,
      hoverOnly,
      clipped,
      clippedList,
      overlaps,
      overlapList,
      numericNoKeypad: noKeypad,
      inputsUnder16px: tinyFont,
      modelVisible: model,
    };
  });
}

/** The active view's camera state (C1 getCamera): [eye x, y, z, target x, y, z] or similar; compared, not read. */
export async function cameraState(page) {
  return page.evaluate(async () => (await import("/src/viewport/dev/probe.ts")).camera().state);
}

/**
 * Real touch input through CDP (Input.dispatchTouchEvent), so the page sees
 * pointerType "touch" pointer events as a phone sends them. Points are CSS px.
 */
export async function touchscreen(page) {
  const cdp = await page.context().newCDPSession(page);
  // `at`: the event's own time (seconds), so a busy page still sees the gaps the gesture had.
  const send = (type, points, at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })), ...(at ? { timestamp: at } : {}) });
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const pause = (ms) => page.waitForTimeout(ms);
  return {
    /** One finger from `a` to `b`. */
    async drag(a, b, steps = 12) {
      await send("touchStart", [a]);
      for (let i = 1; i <= steps; i++) {
        await send("touchMove", [lerp(a, b, i / steps)]);
        await pause(16);
      }
      await send("touchEnd", []);
      await pause(100);
    },
    /** Two fingers: from a0/a1 to b0/b1 (apart = zoom in, together = zoom out, both moving = pan). */
    async two(a0, a1, b0, b1, steps = 12) {
      await send("touchStart", [a0]);
      await send("touchStart", [a0, a1]);
      for (let i = 1; i <= steps; i++) {
        await send("touchMove", [lerp(a0, b0, i / steps), lerp(a1, b1, i / steps)]);
        await pause(16);
      }
      await send("touchEnd", [b0]);
      await send("touchEnd", []);
      await pause(100);
    },
    async tap(at) {
      await send("touchStart", [at]);
      await pause(40);
      await send("touchEnd", []);
      await pause(60);
    },
    /** Two taps 150 ms apart by their own timestamps. */
    async doubleTap(at) {
      const t0 = Date.now() / 1000;
      await send("touchStart", [at], t0);
      await send("touchEnd", [], t0 + 0.04);
      await send("touchStart", [at], t0 + 0.15);
      await send("touchEnd", [], t0 + 0.19);
      await pause(600);
    },
    /** Holds one finger still for `ms`. */
    async hold(at, ms = 700) {
      await send("touchStart", [at]);
      await pause(ms);
      await send("touchEnd", []);
      await pause(150);
    },
    close: () => cdp.detach().catch(() => {}),
  };
}

/** Whether two camera states differ by more than rounding. */
export function cameraMoved(a, b, eps = 1e-3) {
  const x = JSON.stringify(a).match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.map(Number) ?? [];
  const y = JSON.stringify(b).match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.map(Number) ?? [];
  return x.length !== y.length || x.some((v, i) => Math.abs(v - y[i]) > eps);
}
