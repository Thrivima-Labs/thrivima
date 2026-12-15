// E2E (local mode): onboarding, the Learn hub, a tool page, and progress in
// an interactive lesson.
// Usage: node e2e/learn.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();

step("onboarding");
await shell.freshLocal(page, url, { onboarded: false });
await shell.onboardingPick(page, /Mechanical engineers/);
await shot(page, "l1-hub");

step("tool page");
await shell.learnOpenTool(page, "Hole");
const holeRows = await shell.learnTableRows(page);
await shot(page, "l2-tool");
assert(holeRows > 0, "Hole table rows > 0", holeRows);

step("lesson");
await shell.learnHome(page);
await shell.startFirstLesson(page);
const before = await shell.lessonDoneCount(page);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
const after = await shell.lessonDoneCount(page, { atLeast: before + 1 });
await shot(page, "l3-lesson");
assert(after > before, "lessons done after > before", { before, after });

await finish(browser, { holeRows, before, after });
