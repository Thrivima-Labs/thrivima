// Guided lessons, end to end on a real server (learn/lessons): each lesson
// is started from Learn and run in Show me, so every demo builds on the
// exact kernel (faces, edges, sheet metal, DFM, CAM) the way a learner sees
// it. Reports, per lesson, whether it completed or which step failed and
// why, with a screenshot of the end state.
//
//   node apps/web/e2e/lessons.mjs <app url> <out dir> [lesson-id | track:<id> ...]
//
// Needs gc-server (with OCCT) and the Vite dev server: the lesson list is
// read from the app's own index (dev builds only). With no ids, every lesson
// with a Component runs. Exit code 1 when any lesson fails.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [base = "http://localhost:5173", out = "/tmp/lessons-e2e", ...want] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
let crashed = false;
const freshPage = async () => {
  const p = await ctx.newPage();
  p.on("pageerror", (e) => pageErrors.push(e.message));
  p.on("crash", () => (crashed = true));
  return p;
};
let page = await freshPage();

// A dev server that has just started optimises its dependencies on the first page load and reloads
// the page, which can swallow the sign-up: confirm the session, and try again until it holds.
for (let attempt = 1; ; attempt++) {
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  const signedIn = await page
    .evaluate(async () => {
      await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Lesson runner", email: `lessons${Date.now()}${Math.random().toString(36).slice(2, 6)}@example.com`, password: "correct horse battery" }),
      });
      localStorage.setItem("graphicad.onboarded", "1");
      return (await fetch("/api/auth/me")).ok;
    })
    .catch(() => false);
  if (signedIn) break;
  if (attempt >= 5) throw new Error("Could not sign up on the server: is gc-server behind the dev server's /api proxy?");
  await page.waitForTimeout(2000);
}
const index = await page.evaluate(async () => {
  const m = await import("/src/learn/lessons/index.ts");
  return m.LESSON_INDEX.map((l) => ({ id: l.id, track: l.track, tab: l.tab, steps: l.stepCount + (l.setupCount ?? 0) }));
});
const ids = new Set(want.filter((w) => !w.startsWith("track:")));
const tracks = new Set(want.filter((w) => w.startsWith("track:")).map((w) => w.slice(6)));
// Component lessons only: an OpenSCAD lesson's slider steps are the learner's by design (no demo).
const lessons = index.filter((l) => l.tab === "part_studio" && (!want.length || ids.has(l.id) || tracks.has(l.track)));
console.log(`${lessons.length} lessons`);

const results = [];
for (const l of lessons) {
  // A crashed tab (WebGL memory, a dev-server reload mid-lesson) is replaced; the session cookie is the context's.
  if (crashed || page.isClosed()) {
    crashed = false;
    await page.close().catch(() => undefined);
    page = await freshPage();
  }
  const t0 = Date.now();
  const limit = 60000 + l.steps * 45000;
  let outcome = { id: l.id, ok: false, at: null, error: null, seconds: 0 };
  try {
    await page.goto(`${base}/#/learn/lesson:${l.id}`, { waitUntil: "networkidle" });
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Start lesson" }).first().click();
    await page.waitForSelector(".sh-lesson-choose", { timeout: 60000 });
    await page.getByRole("button", { name: /Show me/ }).first().click();
    for (;;) {
      const count = (await page.locator(".sh-lesson-count").textContent().catch(() => "")) ?? "";
      const error = await page.locator(".sh-lesson-error p").textContent().catch(() => null);
      const turn = await page.locator(".sh-lesson-turn").textContent().catch(() => null);
      if (count === "Complete") {
        outcome = { ...outcome, ok: true };
        break;
      }
      if (error || turn || Date.now() - t0 > limit) {
        outcome = { ...outcome, at: count, error: error ?? (turn ? `needs the learner: ${turn}` : "timed out") };
        break;
      }
      await page.waitForTimeout(500);
    }
  } catch (e) {
    outcome = { ...outcome, error: String(e?.message ?? e).split("\n")[0] };
  }
  outcome.seconds = Math.round((Date.now() - t0) / 1000);
  await page.screenshot({ path: join(out, `${l.id}.png`) }).catch(() => undefined);
  results.push(outcome);
  console.log(`${outcome.ok ? "PASS" : "FAIL"} ${l.id} (${outcome.seconds} s)${outcome.ok ? "" : ` at ${outcome.at}: ${outcome.error}`}`);
}
writeFileSync(join(out, "results.json"), JSON.stringify({ results, pageErrors }, null, 2));
if (pageErrors.length) console.log("page errors:", pageErrors.slice(0, 5));
await browser.close();
process.exit(results.every((r) => r.ok) && !pageErrors.length ? 0 : 1);
