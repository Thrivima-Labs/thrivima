/**
 * Every lesson, checked two ways:
 * - its listing (index.ts) says what the lesson says, and every id it names exists;
 * - its demos replay, step by step, through the Assistant's real tools on a
 *   real session and gc-wasm (fakeStudio), and each step reads as done after
 *   its own demo. A wrong tool name, argument or handle fails here.
 */
import { LANGUAGES } from "../../i18n";
import { beforeAll, describe, expect, it } from "vitest";
import { fakeStudio, loadWasm, TAB } from "../../ai/agent/fakeStudio";
import { NO_UI } from "../coach";
import { runDemo } from "../guided/demo";
import { LESSON_INDEX, lessonMeta, metaOf, nextLesson, trackLessons } from "./index";
import { loadAllLessons, loadLesson } from "./load";
import { TRACKS, type Lesson } from "./types";

beforeAll(loadWasm);

describe("the lesson index", () => {
  it("lists every lesson exactly as the lesson describes itself", async () => {
    const all = await loadAllLessons();
    expect(all.map((l) => l.id).sort()).toEqual(LESSON_INDEX.map((l) => l.id).sort());
    for (const l of all) expect(lessonMeta(l.id), l.id).toEqual(metaOf(l));
  });

  it("has unique ids, known tracks and prerequisites that exist", () => {
    const ids = LESSON_INDEX.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tracks = new Set(TRACKS.map((t) => t.id));
    for (const l of LESSON_INDEX) {
      expect(tracks.has(l.track), l.id).toBe(true);
      for (const p of l.prerequisites ?? []) expect(ids, `${l.id} needs ${p}`).toContain(p);
      expect(l.id).toMatch(/^[a-z0-9-]{1,100}$/);
    }
  });

  it("orders a track by level and finds the next lesson", () => {
    const sketch = trackLessons("sketch");
    expect(sketch.map((l) => l.level)).toEqual([...sketch.map((l) => l.level)].sort());
    expect(nextLesson(sketch[0].id)?.id).toBe(sketch[1].id);
    expect(nextLesson(sketch.at(-1)!.id)).toBeNull();
  });

  it("loads a lesson by id, and nothing for an unknown one", async () => {
    expect((await loadLesson("first-part"))?.steps.length).toBe(5);
    expect(await loadLesson("no-such-lesson")).toBeNull();
  });
});

describe("every guide", () => {
  it("has a unique id, a body, and sources that are links", async () => {
    const { ALL_GUIDES } = await import("../guides/index");
    const ids = ALL_GUIDES.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tracks = new Set(TRACKS.map((t) => t.id));
    const NODE_FS: string = "node:fs";
    const { readFileSync, readdirSync } = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(p: URL, e: "utf8"): string; readdirSync(p: URL): string[] };
    const dir = new URL("../../../public/learn/guides/", import.meta.url);
    for (const g of ALL_GUIDES) {
      // A track guide's text is a file the app fetches; the general guides carry theirs inline.
      const body = g.body ?? readFileSync(new URL(`${g.id}.md`, dir), "utf8");
      expect(body.trim().length, g.id).toBeGreaterThan(40);
      expect(body, g.id).not.toMatch(/^\s*<!doctype/i);
      if (g.track) expect(tracks.has(g.track), g.id).toBe(true);
      for (const src of g.sources ?? []) expect(src.url, g.id).toMatch(/^https:\/\//);
    }
    // No orphan files: every guide file belongs to a listed guide; a folder is one language's
    // translations (public/learn/guides/<language>/<id>.md), held to the same rule.
    const languages = new Set(LANGUAGES.map((l) => l.code as string));
    for (const f of readdirSync(dir)) {
      if (languages.has(f)) {
        for (const t of readdirSync(new URL(`${f}/`, dir))) expect(ids, `${f}/${t} has no guide`).toContain(t.replace(/\.md$/, ""));
      } else expect(ids, `${f} has no guide`).toContain(f.replace(/\.md$/, ""));
    }
  });
});

describe("every step", () => {
  it("has words, a check, and a way to point at its control or do it", async () => {
    for (const l of await loadAllLessons()) {
      for (const [i, s] of l.steps.entries()) {
        const where = `${l.id} step ${i + 1}`;
        expect(s.title.trim(), where).not.toBe("");
        expect(s.hint.trim(), where).not.toBe("");
        expect(typeof s.done, where).toBe("function");
        if (s.kind !== "read") expect(!!(s.target || s.demo), `${where} has neither a target nor a demo`).toBe(true);
        for (const t of [s.target ?? []].flat()) expect(t.selector, where).toBeTruthy();
      }
    }
  });
});

/** Whether a step's check can only be answered by the screen (a panel open, a command enabled). */
const screenOnly = (s: Lesson["steps"][number]) => s.kind === "read" || !s.demo || s.demo.some((c) => "click" in c || "command" in c || "run" in c);

describe("demos replay through the real tools", async () => {
  const lessons = (await loadAllLessons()).filter((l) => l.tab === "part_studio");
  for (const l of lessons) {
    it(`${l.id}: each demo makes its step done`, async () => {
      const studio = fakeStudio();
      const env = {
        host: studio.host,
        doc: () => studio.session.doc(),
        tab: TAB,
        apply: (op: Parameters<typeof studio.session.apply>[0], label: string) => studio.session.apply(op, { label }),
        command: () => true,
        click: () => true,
      };
      // The setup (an earlier lesson's work) runs first, unchecked; then the steps, each checked.
      // Real faces, edges, sheet metal, DFM, CAM and server records need the server: e2e/lessons.mjs
      // checks everything from the first such step on.
      const all = [...(l.setup ?? []).map((s) => ({ s, checked: false })), ...l.steps.map((s) => ({ s, checked: true }))];
      const upTo = all.findIndex(({ s }) => s.needsKernel);
      const played = all.slice(0, upTo < 0 ? undefined : upTo);
      for (const [i, { s, checked }] of played.entries()) {
        if (!s.demo) continue;
        await runDemo(s.demo, s.title, env);
        if (checked && !screenOnly(s)) expect(s.done(studio.session.doc(), NO_UI), `${l.id} step ${i + 1 - (l.setup?.length ?? 0)} (${s.title}) is not done after its demo`).toBe(true);
      }
      // Each demo with tool calls is one undo step.
      const toolSteps = played.filter(({ s }) => s.demo?.some((c) => "tool" in c)).length;
      expect(studio.session.history().length).toBe(toolSteps);
    });
  }
});
