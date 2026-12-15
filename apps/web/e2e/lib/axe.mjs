// Accessibility scans with axe-core (R6-D). axe-core is MPL-2.0 and a dev
// dependency only: it is injected into the page under test by the e2e run
// and never reaches the app's bundle.
//
//   import { axeScan, writeAxeReport } from "./lib/axe.mjs";
//   const scans = [];
//   scans.push(await axeScan(page, "import dialog", { include: ['[role="dialog"]'] }));
//   writeAxeReport(outDir, scans);   // axe-report.json + axe-report.txt
//
// Only WCAG 2.0, 2.1 and 2.2 level A and AA rules run, so a "violation" is a
// conformance failure, not a best-practice hint.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const AXE_SOURCE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const AXE_VERSION = require("axe-core/package.json").version;

export const WCAG_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/**
 * Runs axe on the page as it is now. `include` and `exclude` are CSS
 * selectors (axe's context); by default the whole document. Returns one scan:
 * `{ name, url, violations: [{ id, impact, help, helpUrl, tags, nodes: [{ target, html, summary }] }], passes, incomplete }`.
 */
export async function axeScan(page, name, { include, exclude = [], rules } = {}) {
  const loaded = await page.evaluate(() => typeof window.axe !== "undefined");
  // Inline, so the run makes no request to another origin (the harness fails on those).
  if (!loaded) await page.addScriptTag({ content: AXE_SOURCE });
  // Let animations and transitions (dialogs fading in, a theme's colours changing) finish, so colours
  // are measured at rest; infinite ones (spinners) are skipped, and the wait is capped at 2 s.
  await page.waitForTimeout(150);
  await page.evaluate(() =>
    Promise.race([
      Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming?.().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))),
      new Promise((r) => setTimeout(r, 2000)),
    ]),
  );
  const raw = await page.evaluate(
    async ({ include, exclude, tags, rules }) => {
      const context = include?.length ? { include: include.map((s) => [s]), exclude: exclude.map((s) => [s]) } : exclude.length ? { exclude: exclude.map((s) => [s]) } : document;
      const r = await window.axe.run(context, {
        runOnly: { type: "tag", values: tags },
        resultTypes: ["violations", "incomplete"],
        ...(rules ? { rules } : {}),
      });
      const nodes = (list) =>
        list.map((n) => ({ target: n.target.map(String), html: n.html.slice(0, 240), summary: (n.failureSummary ?? "").slice(0, 400) }));
      return {
        violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, tags: v.tags, nodes: nodes(v.nodes) })),
        incomplete: r.incomplete.length,
        passes: r.passes.length,
      };
    },
    { include, exclude, tags: WCAG_AA_TAGS, rules },
  );
  return { name, url: page.url(), at: new Date().toISOString(), ...raw };
}

/** How many nodes fail across `scans`. */
export const violationCount = (scans) => scans.reduce((n, s) => n + s.violations.reduce((m, v) => m + v.nodes.length, 0), 0);

/** Writes `axe-report.json` (every scan) and `axe-report.txt` (a short summary) into `dir`. */
export function writeAxeReport(dir, scans, { title = "axe-core WCAG 2.2 A/AA" } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "axe-report.json"), JSON.stringify({ axe: AXE_VERSION, tags: WCAG_AA_TAGS, scans }, null, 2));
  const lines = [`${title} (axe-core ${AXE_VERSION}; tags ${WCAG_AA_TAGS.join(", ")})`, ""];
  for (const s of scans) {
    const n = s.violations.reduce((m, v) => m + v.nodes.length, 0);
    lines.push(`${n ? "FAIL" : "PASS"}  ${s.name}: ${n} failing node(s), ${s.passes} rules passed, ${s.incomplete} to review by hand`);
    for (const v of s.violations) {
      lines.push(`      ${v.id} (${v.impact}): ${v.help}`);
      for (const node of v.nodes.slice(0, 5)) lines.push(`        ${node.target.join(" ")}  ${node.summary.split("\n").slice(0, 2).join(" ")}`);
    }
  }
  lines.push("", `${violationCount(scans)} failing node(s) in ${scans.length} scan(s).`);
  writeFileSync(join(dir, "axe-report.txt"), `${lines.join("\n")}\n`);
  return lines.join("\n");
}
