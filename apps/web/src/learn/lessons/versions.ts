/**
 * Track "versions" (learn/lessons/types.ts TRACKS): versions, history,
 * branches, merges, design reviews and releases, on a small parametric plate.
 *
 * These are server records, not document content: a version, a branch, a
 * review or a release never shows in the Document. Steps tick off from what
 * the app shows instead (the branch chip in the header, a row in Versions &
 * history, a review's conflicts, a release card), and from the model where
 * the result is geometry (a merge, a restore). Demos use the app's own
 * collaboration commands (collab/commands.ts) and press its own controls; a
 * `run` demo does what a command cannot take as a fixed argument (a
 * version's id, typing into the release form).
 *
 * Everything after the plate needs a Thrivima server, so the first such step
 * marks needsKernel: the quick replay test stops there and e2e/lessons.mjs
 * runs the rest, signed in, on a real server.
 */
import type { Document, Feature } from "../../doc/types";
import { type CoachTarget, findTarget, type LessonUi } from "../coach";
import { feats, mm, variableExpr } from "./checks";
import type { DemoCall, DemoContext, Lesson, LessonStep } from "./types";

// ---------------------------------------------------------------- reading the model

const named = (d: Document, kind: string, name: string): Feature | undefined => feats(d, kind).find((f) => f.name === name);
const varMm = (d: Document, v: string) => mm(variableExpr(d, v));
const hasSlot = (d: Document) => !!named(d, "extrude", "Cable slot");
const plateDone = (d: Document) => !!named(d, "extrude", "Plate") && variableExpr(d, "thickness") !== undefined && variableExpr(d, "corner_r") !== undefined;

// ---------------------------------------------------------------- reading the screen

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const VERSIONS_RAIL: CoachTarget = { selector: "[data-dock-button]", name: /Versions/, side: "left" };
const REVIEWS_RAIL: CoachTarget = { selector: "[data-dock-button]", name: /^Reviews/, side: "left" };
const RELEASES_RAIL: CoachTarget = { selector: "[data-dock-button]", name: /^Releases/, side: "left" };
const VARIABLES: CoachTarget = { selector: "[data-dock-button]", name: "Variables", side: "left" };
const BRANCH_CHIP: CoachTarget = { selector: ".sh-branch", side: "bottom" };
const SAVE_VERSION: CoachTarget = { selector: "button", name: "Save version", side: "left" };
const btn = (name: string | RegExp, side: CoachTarget["side"] = "left"): CoachTarget => ({ selector: "button", name, side });
const reviewTab = (name: string | RegExp): CoachTarget => ({ selector: '.co-review-tabs [role="tab"]', name, side: "left" });
const MERGE_BUTTON: CoachTarget = { selector: ".co-merge-actions button", name: /^Merge into main/, side: "left" };

const panelOpen = (ui: LessonUi, id: "versions" | "reviews" | "releases") => ui.visible({ selector: `[data-dock-panel="${id}"]` });
const onBranch = (ui: LessonUi, b: string) => ui.visible({ selector: ".sh-branch", name: `Branch: ${b}` });
const versionRow = (ui: LessonUi, name: string) => ui.visible({ selector: ".co-version-row", name: new RegExp(`^${esc(name)},`) });
const branchRow = (ui: LessonUi, name: string) => ui.visible({ selector: ".co-branch-row", name: new RegExp(`^${esc(name)}`) });
const comparing = (ui: LessonUi, label: string, b = "main") => ui.visible({ selector: ".co-compare", name: `${label} compared with ${b}` });
const reviewOpen = (ui: LessonUi, title: string) => ui.visible({ selector: ".co-review-title", name: title });
const tabSelected = (ui: LessonUi, name: string | RegExp) => ui.visible({ selector: '.co-review-tabs [role="tab"][aria-selected="true"]', name });
const releaseCard = (ui: LessonUi, title: string, state: "Released" | "Obsolete" | "Approved" | "Waiting for approval") => ui.visible({ selector: "li.release", name: `${title}, ${state}` });
const diff3d = (ui: LessonUi) => ui.visible({ selector: ".co-diff-dialog" });

const branchHint = (ui: LessonUi, b: string) => (onBranch(ui, b) ? null : `You are not on ${b}: pick it in the branch menu at the top left.`);

// ---------------------------------------------------------------- doing things on screen (run demos)

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Waits for `fn` to return something, polling; throws `what` is missing after `ms`. */
async function waitFor<T>(fn: () => T | null | undefined | false, what: string, ms = 30000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`${what} did not appear.`);
    await sleep(150);
  }
}

/** Presses a control as a user does (LessonOverlay's click demos do the same). */
function press(el: HTMLElement): void {
  const opts = { bubbles: true, cancelable: true, button: 0, buttons: 1, view: window };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mousedown", opts));
  el.dispatchEvent(new PointerEvent("pointerup", { ...opts, buttons: 0, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { ...opts, buttons: 0 }));
  el.click();
}

const enabled = (el: HTMLElement | null) => !!el && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true";

/** Presses a control once it is on screen and enabled (a comparison or a review loads first). */
async function pressWhenReady(t: CoachTarget, ms = 45000): Promise<void> {
  const el = await waitFor(() => {
    const e = findTarget(t);
    return enabled(e) ? e : null;
  }, `“${String(t.name ?? t.selector)}”`, ms);
  press(el);
}
const pressing = (t: CoachTarget): DemoCall => ({ run: () => pressWhenReady(t) });

/** Types into a React-controlled field: the native setter, then an input event, as typing does. */
function typeText(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
  set?.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The field a Field label names, inside `root`. */
function fieldByLabel(root: ParentNode, label: string): HTMLInputElement | HTMLTextAreaElement | null {
  const l = [...root.querySelectorAll<HTMLLabelElement>("label.ui-field-label")].find((x) => x.textContent?.trim() === label);
  const el = l?.htmlFor ? document.getElementById(l.htmlFor) : null;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
}

/** Closes the open dialog (the 3D diff) as Esc does. */
function closeDialog(): void {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
}

// App modules load with the demo that needs them, never with this module: a lazy lesson chunk that imports
// what the first load also uses makes the bundler split those modules into many shared chunks, which grows
// the first load (learn/lessons/types.ts says more).
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => (await import("../../api/http")).api<T>(method, path, body);

/** The lesson's document id: the document's own, else the one in the address. */
const docIdOf = (c: DemoContext) => c.doc.id || decodeURIComponent(/#\/d\/([^/?]+)/.exec(location.hash)?.[1] ?? "");

async function versionId(c: DemoContext, name: string): Promise<string> {
  const vs = await api<{ id: string; name: string }[]>("GET", `/documents/${encodeURIComponent(docIdOf(c))}/versions`);
  const v = vs.find((x) => x.name === name);
  if (!v) throw new Error(`There is no version called ${name} yet.`);
  return v.id;
}

async function command(id: string, args?: unknown): Promise<void> {
  const { runCommand } = await import("../../ui/commands/registry");
  if (!runCommand(id, args)) throw new Error(`“${id}” can't run right now.`);
}

interface ReleaseForm {
  title: string;
  notes: string;
  /** Typed over the suggestion; the next revision keeps the last one's part number by itself. */
  partNumber?: string;
  /** The revision the form should suggest: wait for the item's history before ticking it, as a person would. */
  revision?: string;
}

/** In the open New release form: tick the Component, then part number, title and notes. */
async function fillRelease(f: ReleaseForm): Promise<void> {
  const dialog = await waitFor(() => document.querySelector<HTMLElement>(".co-release-dialog"), "The New release form");
  const row = await waitFor(() => dialog.querySelector<HTMLElement>(".release-pick"), "The Component in the release form");
  // Ticking copies the last revision's part number, once the form has loaded the item's history.
  if (f.revision) await waitFor(() => row.querySelector<HTMLInputElement>('input[aria-label^="Revision for"]')?.placeholder === f.revision, `The suggested revision ${f.revision}`);
  if (!row.classList.contains("is-on")) press(await waitFor(() => row.querySelector<HTMLElement>("label.ui-checkbox"), "The Component's tick box"));
  await waitFor(() => dialog.querySelector(".release-pick.is-on"), "The ticked Component");
  if (f.partNumber) {
    const pn = await waitFor(() => {
      const el = dialog.querySelector<HTMLInputElement>('.release-pick.is-on input[aria-label^="Part number for"]');
      return el && !el.disabled ? el : null;
    }, "The part number field");
    typeText(pn, f.partNumber);
  } else if (f.revision && f.revision !== "A") {
    await waitFor(() => dialog.querySelector<HTMLInputElement>('.release-pick.is-on input[aria-label^="Part number for"]')?.value.trim(), "The part number carried over from the last revision");
  }
  typeText(await waitFor(() => fieldByLabel(dialog, "Title"), "The release title field"), f.title);
  typeText(await waitFor(() => fieldByLabel(dialog, "Notes"), "The release notes field"), f.notes);
}

/** A whole release from the current branch, through the New release form: open, fill, review, create. */
async function releaseNow(f: ReleaseForm): Promise<void> {
  await command("release.create");
  await fillRelease(f);
  await pressWhenReady(btn("Review release"));
  await pressWhenReady(btn("Create version and release"));
  await waitFor(() => findTarget({ selector: "li.release", name: `${f.title}, Released` }), `The release “${f.title}”`, 60000);
}

async function reviewIdByTitle(c: DemoContext, title: string): Promise<string> {
  const rs = await api<{ id: string; title: string }[]>("GET", `/documents/${encodeURIComponent(docIdOf(c))}/reviews`);
  const r = rs.find((x) => x.title === title);
  if (!r) throw new Error(`There is no review called ${title}.`);
  return r.id;
}

// ---------------------------------------------------------------- the plate every lesson works on

/**
 * An 80 × 50 mm mounting plate with two 6.6 mm clearance holes for M6, its
 * thickness and corner radius as variables: the values the lessons change,
 * merge and argue about.
 */
const PLATE: DemoCall[] = [
  { tool: "set_variable", args: { name: "thickness", value: "6 mm" } },
  { tool: "set_variable", args: { name: "corner_r", value: "4 mm" } },
  {
    tool: "create_sketch",
    args: {
      plane: "plane:top",
      name: "Plate sketch",
      entities: [
        { type: "rectangle", id: "plate", center: [0, 0], width: 80, height: 50, fixed: true },
        { type: "circle", id: "h1", center: [-28, 0], diameter: 6.6 },
        { type: "circle", id: "h2", center: [28, 0], diameter: 6.6 },
      ],
    },
  },
  { tool: "add_extrude", args: { profiles: ["${2.regions.0.ref}"], depth: "thickness", name: "Plate" } },
];

const modelPlate: LessonStep = {
  title: "Model the plate",
  hint: "In Variables, add thickness = 6 mm and corner_r = 4 mm. Sketch an 80 × 50 mm rectangle on Top with two 6.6 mm holes 28 mm either side of centre, then Extrude it by thickness and name it Plate.",
  body: "Version control works on any model, but a parametric one shows it best: the changes you will compare and merge are values with names, not lumps of geometry. Put the sizes people will argue about later into variables from the start.",
  target: VARIABLES,
  done: plateDone,
  diagnose: (d) => (variableExpr(d, "thickness") === undefined ? "Add the variable thickness first." : variableExpr(d, "corner_r") === undefined ? "Add the variable corner_r." : "Extrude the plate sketch by thickness and name it Plate."),
  demo: PLATE,
};

const roundCorners: LessonStep = {
  title: "Round the corners with corner_r",
  hint: "Click Fillet, pick the four vertical corner edges, type corner_r as the radius and press Done.",
  body: "A radius driven by a variable is one more value a teammate can change on a branch, and one more place two people can disagree: exactly what the merge lessons need.",
  target: btn("Fillet", "bottom"),
  needsKernel: true,
  done: (d) => !!named(d, "fillet", "Corners"),
  diagnose: (d) => (feats(d, "fillet").length ? "Name the fillet Corners." : "No fillet yet."),
  demo: [
    { tool: "find_edges", args: (c: DemoContext) => ({ feature: named(c.doc, "extrude", "Plate")?.id ?? "Plate", along: "z", shape: "line" }) },
    { tool: "add_fillet", args: (c: DemoContext) => ({ edges: ((c.results[0] as { edges?: { ref: string }[] }).edges ?? []).map((e) => e.ref), radius: "corner_r", name: "Corners" }) },
  ],
};

const setVar = (name: string, value: string): DemoCall => ({ tool: "set_variable", args: { name, value } });

const openVersions: LessonStep = {
  title: "Open Versions & history",
  hint: "Click Versions & history on the right-hand rail.",
  body: "The panel has three parts: the document's branches, its named versions, and the history of every change on the branch you are on. History is kept for you; a version is a point you choose to name.",
  target: VERSIONS_RAIL,
  done: (_d, ui) => panelOpen(ui, "versions"),
  demo: [{ command: "panel.versions" }],
};

const saveVersion = (name: string, description: string, body: string): LessonStep => ({
  title: `Save version ${name}`,
  hint: `Press Save version (the milestone icon in the Versions header), name it ${name}, describe it as “${description}” and save.`,
  body,
  target: SAVE_VERSION,
  done: (_d, ui) => versionRow(ui, name),
  diagnose: (_d, ui) => (panelOpen(ui, "versions") ? `No version called ${name} in the list yet.` : "Open Versions & history to see the versions."),
  demo: [{ command: "panel.versions" }, { command: "version.save", args: { name, description } }],
});

const switchTo = (b: string, title: string, body: string, also?: (d: Document) => boolean, alsoWhy?: string): LessonStep => ({
  title,
  hint: `Open the branch menu at the top left and choose ${b}.`,
  body,
  target: BRANCH_CHIP,
  done: (d, ui) => onBranch(ui, b) && (also ? also(d) : true),
  diagnose: (d, ui) => branchHint(ui, b) ?? (also && !also(d) ? (alsoWhy ?? null) : null),
  demo: [{ run: closeDialogIfOpen }, { command: "branch.switch", args: { name: b } }],
});

function closeDialogIfOpen(): Promise<void> {
  if (document.querySelector(".co-diff-dialog")) closeDialog();
  return sleep(300);
}

const newBranch = (b: string, body: string, extra: Partial<LessonStep> = {}): LessonStep => ({
  title: `Create the branch ${b}`,
  hint: `Open the branch menu at the top left, choose New branch from here… and name it ${b}.`,
  body,
  target: BRANCH_CHIP,
  done: (_d, ui) => onBranch(ui, b),
  diagnose: (_d, ui) => branchHint(ui, b),
  demo: [{ command: "branch.create", args: { name: b } }],
  ...extra,
});

const SLOT: DemoCall[] = [
  { tool: "create_sketch", args: { plane: "plane:top", name: "Slot sketch", entities: [{ type: "rectangle", id: "slot", center: [0, 0], width: 30, height: 10, fixed: true }] } },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], end: "through_all", operation: "remove", name: "Cable slot" } },
];

const cutSlot = (b: string): LessonStep => ({
  title: "Cut a cable slot on the branch",
  hint: "Sketch a 30 × 10 mm rectangle on Top at the centre, then Extrude it Through all as a Remove and name it Cable slot.",
  body: "This is the idea under test: a slot for a sensor cable between the two holes. It is only on the branch; main, and everyone working from it, still has a plain plate.",
  target: btn("Extrude", "bottom"),
  done: (d, ui) => hasSlot(d) && onBranch(ui, b),
  diagnose: (d, ui) => branchHint(ui, b) ?? (hasSlot(d) ? null : "No extrude called Cable slot yet."),
  demo: SLOT,
});

const requestReview = (title: string, description: string, source: string, body: string): LessonStep => ({
  title: "Request a review",
  hint: `Open Reviews on the right-hand rail and press Request review: from ${source} into main, title it “${title}”, describe the change and press Request review.`,
  body,
  target: [{ selector: "button", name: "Request review", side: "left" }, REVIEWS_RAIL],
  done: (_d, ui) => reviewOpen(ui, title),
  diagnose: (_d, ui) => (panelOpen(ui, "reviews") ? `Open the review “${title}” in Reviews.` : "Open Reviews on the right-hand rail."),
  demo: [{ command: "review.request", args: { title, description, source, target: "main" } }],
});

const mergeReview = (done: (d: Document) => boolean, missing: string, body: string): LessonStep => ({
  title: "Merge into main",
  hint: "On the review's Conversation tab, press Merge into main in the merge box.",
  body,
  target: MERGE_BUTTON,
  done: (d, ui) => onBranch(ui, "main") && done(d),
  diagnose: (d, ui) => branchHint(ui, "main") ?? (done(d) ? null : missing),
  demo: [{ click: reviewTab(/^Conversation/) }, pressing(MERGE_BUTTON)],
});

const openReleases: LessonStep = {
  title: "Open Releases",
  hint: "Click Releases on the right-hand rail.",
  body: "Releases lists every release of this document's parts: what was released, at which revision, from which version, and whether it is still current.",
  target: RELEASES_RAIL,
  done: (_d, ui) => panelOpen(ui, "releases"),
  demo: [{ command: "panel.releases" }],
};

const releaseStep = (title: string, f: ReleaseForm, label: string, body: string): LessonStep => ({
  title,
  hint: `In Releases press New release, tick Component 1${f.partNumber ? `, part number ${f.partNumber}` : " (the part number carries over)"}, title it “${f.title}”, press Review release, then Create version and release.`,
  body,
  target: RELEASES_RAIL,
  done: (_d, ui) => releaseCard(ui, f.title, "Released"),
  diagnose: (_d, ui) => (panelOpen(ui, "releases") ? `No released release called “${f.title}” yet (${label}).` : "Open Releases on the right-hand rail."),
  demo: [{ run: () => releaseNow(f) }],
});

// ---------------------------------------------------------------- the lessons

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "ver-save-compare",
    title: "Save versions and compare them",
    summary: "Name the moments that matter as versions, read the change history, and compare two versions in words and in 3D.",
    minutes: 12,
    track: "versions",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part", "variables"],
    tools: ["variables", "extrude", "fillet"],
    steps: [
      modelPlate,
      roundCorners,
      openVersions,
      saveVersion("V1", "First design, 6 mm plate", "Name a version when the design means something to someone else: sent for a quote, printed for a test, shown to a customer. A version never changes, so “the plate we quoted” always means exactly this geometry, whatever happens to the model afterwards."),
      {
        title: "Change the design: 8 mm thick",
        hint: "In Variables, change thickness to 8 mm.",
        body: "Keep working as usual. Nothing needs checking in or out: every edit lands in the branch's history as you make it, and the version you saved stays as it was.",
        target: VARIABLES,
        done: (d) => varMm(d, "thickness") === 8,
        diagnose: (d) => `thickness is ${variableExpr(d, "thickness") ?? "not set"}: make it 8 mm.`,
        demo: [setVar("thickness", "8 mm")],
      },
      {
        title: "Every change is in the history",
        hint: "Look at the history under Versions: each edit with who made it and when.",
        body: "History answers “what happened, and who did it”; versions answer “which one did we mean”. Right-click any change in the history to compare it with now, restore it or start a branch from it. Undo only takes back your own edits, even while others work in the same document.",
        kind: "read",
        target: { selector: ".co-history", side: "left" },
        done: () => false,
      },
      saveVersion("V2", "8 mm plate for stiffness", "Two named versions make the comparison you will show in a meeting: V1 against V2, not “change 14 against change 27”. Say why in the description; in a year nobody will remember."),
      {
        title: "Compare V1 with now",
        hint: "On the V1 row, press Compare.",
        body: "Compare always measures a version against the branch you are on, so “what changed since V1” is one click. The same works for a branch or any single change in the history.",
        target: btn("Compare V1 with main"),
        done: (_d, ui) => comparing(ui, "V1"),
        demo: [{ click: btn("Compare V1 with main") }],
      },
      {
        title: "Read the list of changes",
        hint: "Read the comparison at the top of the panel.",
        body: "The comparison lists what differs in words: the variable thickness went from 6 mm to 8 mm. In a parametric model one changed value is the whole story; the geometry follows from it. That is why checking a parametric change is quicker and safer than comparing two exported STEP files by eye.",
        kind: "read",
        target: { selector: ".co-compare", side: "left" },
        done: () => false,
      },
      {
        title: "See it in 3D",
        hint: "Press View 3D changes in the comparison.",
        body: "Added material shows in one colour, removed material in another, the rest faded, and the legend gives each volume. A thickness change adds an even layer; anything unexpected, such as a hole that moved, stands out at once.",
        target: btn(/View 3D changes/),
        done: (_d, ui) => diff3d(ui),
        demo: [pressing({ selector: ".co-compare button", name: /View 3D changes/ })],
      },
      {
        title: "Put them side by side",
        hint: "In the 3D changes window, choose Side by side.",
        body: "Overlay shows the difference; Side by side shows both designs as they are, with the cameras linked. Use Overlay to find a change and Side by side to judge it, for example whether a thicker plate still fits its pocket.",
        target: { selector: ".co-diff-dialog .ui-segmented-item", name: "Side by side" },
        done: (_d, ui) => ui.visible({ selector: ".co-diff-views.is-split" }),
        demo: [{ click: { selector: ".co-diff-dialog .ui-segmented-item", name: "Side by side" } }],
      },
    ],
  },

  // ---------------------------------------------------------------- 2
  {
    id: "ver-restore",
    title: "Go back to an earlier version safely",
    summary: "Keep an experiment as a version, look at the old design read-only, restore it in one undoable step, and pick the experiment up again on a branch.",
    minutes: 12,
    track: "versions",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["ver-save-compare"],
    tools: ["variables"],
    setup: [modelPlate, roundCorners, saveVersion("V1", "First design, 6 mm plate", "")],
    steps: [
      {
        title: "Undo, restore or branch?",
        hint: "Read how the three differ, then go on.",
        body: "Undo takes back your own last edits, one at a time. Restore makes the whole branch match a version in one step, whoever made the changes since. Branch from a version starts a separate line from it and leaves the branch you are on alone. None of them deletes history: every change stays on record.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Try a bold change",
        hint: "In Variables, set thickness to 12 mm and corner_r to 10 mm.",
        body: "An experiment: a much heavier plate with big corners. It may turn out to be wrong, and that is the point of this lesson: you can try it on main without fear, because V1 is safe.",
        target: VARIABLES,
        done: (d) => varMm(d, "thickness") === 12 && varMm(d, "corner_r") === 10,
        diagnose: (d) => `thickness is ${variableExpr(d, "thickness")}, corner_r is ${variableExpr(d, "corner_r")}: make them 12 mm and 10 mm.`,
        demo: [setVar("thickness", "12 mm"), setVar("corner_r", "10 mm")],
      },
      { ...openVersions, needsKernel: true },
      saveVersion("V2 experiment", "12 mm plate, 10 mm corners", "Before you go back, keep where you are. A restore loses nothing, but a named version of the experiment is far easier to find again than change 23 in the history, and a colleague may want to see it."),
      {
        title: "Open V1 read-only",
        hint: "Click the V1 row in Versions.",
        body: "Opening a version shows it exactly as it was saved, with its feature list and its geometry rebuilt at that point, without touching the branch. Look before you restore: check it is the one you mean.",
        target: { selector: ".co-version-row", name: /^V1,/, side: "left" },
        done: (_d, ui) => ui.visible({ selector: ".co-version-dialog" }),
        demo: [{ click: { selector: ".co-version-row", name: /^V1,/ } }],
      },
      {
        title: "Restore V1 on main",
        hint: "In the V1 window, press Restore on main.",
        body: "Restore changes the branch to match V1 as one change, named “Restored V1” in the history. Everyone on main sees it at once. It is an ordinary edit: undo takes it back, and V2 experiment is still there.",
        target: { selector: ".co-version-dialog button", name: "Restore on main" },
        done: (d) => varMm(d, "thickness") === 6 && varMm(d, "corner_r") === 4,
        diagnose: (d) => `thickness is ${variableExpr(d, "thickness")}, corner_r is ${variableExpr(d, "corner_r")}: V1 had 6 mm and 4 mm.`,
        demo: [pressing({ selector: ".co-version-dialog button", name: "Restore on main" })],
      },
      {
        title: "Find the restore in the history",
        hint: "Look at the top of the history in Versions & history.",
        body: "The restore is one entry, “Restored V1”, with your name on it. Nothing before it was rewritten: the experiment's changes are still listed below it. A team can always see who went back, and to what.",
        target: { selector: ".co-history", side: "left" },
        done: (_d, ui) => ui.visible({ selector: ".co-history-summary", name: /^Restored V1/ }),
        demo: [{ command: "panel.versions" }],
      },
      {
        title: "Nothing was lost",
        hint: "On the V2 experiment row, press Compare.",
        body: "The experiment is one click away: the comparison shows exactly what it changed against main as it is now. This is the habit that makes bold changes cheap: save, try, compare, keep or go back.",
        target: btn("Compare V2 experiment with main"),
        done: (_d, ui) => comparing(ui, "V2 experiment"),
        demo: [{ click: btn("Compare V2 experiment with main") }],
      },
      {
        title: "Pick the experiment up on a branch",
        hint: "Right-click V2 experiment, choose Branch from here and name it experiment-12mm.",
        body: "If the experiment deserves more work, branch from its version instead of restoring it on main. The branch starts at V2 experiment, and main stays at V1 for everyone else until the idea has earned a review.",
        target: { selector: ".co-version-row", name: /^V2 experiment,/, side: "left" },
        done: (d, ui) => onBranch(ui, "experiment-12mm") && varMm(d, "thickness") === 12,
        diagnose: (_d, ui) => branchHint(ui, "experiment-12mm"),
        demo: [{ run: async (c) => await command("version.branch", { versionId: await versionId(c, "V2 experiment"), name: "experiment-12mm" }) }],
      },
      switchTo("main", "Back to main", "Main still has the 6 mm plate of V1: the experiment lives only on its branch. Switching branches is how you move between lines of work; the header always says which one you are on.", (d) => varMm(d, "thickness") === 6, "main should have the 6 mm plate."),
    ],
  },

  // ---------------------------------------------------------------- 3
  {
    id: "ver-branch",
    title: "Branch to try an idea",
    summary: "Try a design idea on its own branch, switch between it and main, compare them in 3D, and name the branch so a team can find it.",
    minutes: 12,
    track: "versions",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["ver-save-compare"],
    tools: ["extrude"],
    setup: [modelPlate, roundCorners],
    steps: [
      {
        title: "Why branch?",
        hint: "Read why, then go on.",
        body: "Main is the design everyone builds on: drawings, assemblies and releases come from it. An idea that may not work belongs on a branch, a separate line of changes that starts from main. You can switch back any time, and when the idea is good, merge it.",
        kind: "read",
        done: () => false,
      },
      { ...saveVersion("V1", "Plain plate", "Mark where the branch starts. It is not required, but “the slot idea against V1” is the comparison you will want to show."), needsKernel: true },
      newBranch("slot-idea", "A branch is cheap: it copies nothing, it records where it started. Name it after the idea, not after yourself, so others know what it is for."),
      cutSlot("slot-idea"),
      switchTo("main", "Switch back to main", "Main has no slot: the branch's changes stay on the branch until it is merged. Anyone working on main, or a drawing made from it, sees nothing of your experiment.", (d) => !hasSlot(d), "main should not have the slot."),
      {
        title: "Compare the branch with main",
        hint: "In Versions & history, right-click slot-idea and choose Compare with current.",
        body: "Comparing branches lists what merging would bring across: here one sketch and one extrude. Read it before any merge; it is the change you are asking people to accept.",
        target: { selector: ".co-branch-row", name: /^slot-idea/, side: "left" },
        done: (_d, ui) => comparing(ui, "slot-idea"),
        demo: [{ command: "branch.compare", args: { name: "slot-idea" } }],
      },
      {
        title: "See the slot in 3D",
        hint: "Press View 3D changes in the comparison.",
        body: "The slot's material shows in colour against the plain plate. Check it from below too: a through cut that missed the plate, or one that cut into a hole, is obvious here and easy to miss in the feature list.",
        target: btn(/View 3D changes/),
        done: (_d, ui) => diff3d(ui),
        demo: [pressing({ selector: ".co-compare button", name: /View 3D changes/ })],
      },
      switchTo("slot-idea", "Go back to the branch", "Close the 3D view and switch again: the slot is back. Each branch keeps its own model, history and undo; switching is instant and safe, even with unsaved-looking work, because every edit is already stored.", hasSlot, "slot-idea should have the slot."),
      {
        title: "Give the branch a clear name",
        hint: "In Versions & history, right-click slot-idea, choose Rename… and call it idea-cable-slot.",
        body: "Teams start branch names with what kind of change they are: idea- for experiments, eco- for engineering changes, fix- for corrections. The list then sorts them by kind, and a reviewer knows what to expect before opening one.",
        target: { selector: ".co-branch-row", name: /^slot-idea/, side: "left" },
        done: (_d, ui) => onBranch(ui, "idea-cable-slot"),
        diagnose: (_d, ui) => branchHint(ui, "idea-cable-slot"),
        demo: [{ command: "branch.rename", args: { name: "slot-idea", newName: "idea-cable-slot" } }],
      },
      saveVersion("Slot idea A", "30 × 10 mm cable slot", "Versions work on any branch, and each records the branch it came from (the row says so). Save one before you show the idea to anyone, so the discussion refers to a design that cannot move under it."),
      switchTo("main", "Leave the idea and return to main", "The branch stays as it is until someone merges or deletes it. An idea parked on a branch costs nothing; the next lesson merges one.", (d) => !hasSlot(d), "main should not have the slot."),
    ],
  },

  // ---------------------------------------------------------------- 4
  {
    id: "ver-merge",
    title: "Merge a branch, and resolve a conflict",
    summary: "Merge changes to different values cleanly, then make two branches change the same value and choose which one to keep in a review.",
    minutes: 15,
    track: "versions",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["ver-branch"],
    tools: ["variables"],
    setup: [modelPlate, roundCorners],
    steps: [
      {
        title: "How a merge works",
        hint: "Read how a merge decides, then go on.",
        body: "A merge compares three states: where the branch started (the base), the branch now, and main now. A value changed on one side only is taken from that side. A value changed on both sides, differently, is a conflict: Thrivima will not guess which is right. It works per value, so two people changing different features or variables never conflict.",
        kind: "read",
        done: () => false,
      },
      newBranch("stiffer", "This branch will make the plate thicker while someone else changes the corners on main.", { needsKernel: true }),
      {
        title: "On the branch: 8 mm thick",
        hint: "In Variables, change thickness to 8 mm.",
        body: "One change on the branch: thickness. The base, where the branch started, still says 6 mm.",
        target: VARIABLES,
        done: (d, ui) => onBranch(ui, "stiffer") && varMm(d, "thickness") === 8,
        diagnose: (d, ui) => branchHint(ui, "stiffer") ?? `thickness is ${variableExpr(d, "thickness")}: make it 8 mm.`,
        demo: [setVar("thickness", "8 mm")],
      },
      switchTo("main", "Back to main", "Main still has 6 mm: the branch's change waits on the branch.", (d) => varMm(d, "thickness") === 6, "main should still have 6 mm."),
      {
        title: "Meanwhile on main: 6 mm corners",
        hint: "In Variables, change corner_r to 6 mm.",
        body: "Work on main goes on while the branch exists; that is normal in a team. This change touches a different value from the branch's, so the merge will take both.",
        target: VARIABLES,
        done: (d, ui) => onBranch(ui, "main") && varMm(d, "corner_r") === 6,
        diagnose: (d, ui) => branchHint(ui, "main") ?? `corner_r is ${variableExpr(d, "corner_r")}: make it 6 mm.`,
        demo: [setVar("corner_r", "6 mm")],
      },
      {
        title: "Merge stiffer into main",
        hint: "In Versions & history, right-click stiffer and choose Merge into main (or switch to it and press Merge into main under Branches).",
        body: "No conflict: thickness came from the branch, corner_r from main. The merge lands on main as one change, “Merged branch stiffer into main”, so one undo takes it back if it was premature.",
        target: VERSIONS_RAIL,
        done: (d, ui) => onBranch(ui, "main") && varMm(d, "thickness") === 8 && varMm(d, "corner_r") === 6,
        diagnose: (d) => `main has thickness ${variableExpr(d, "thickness")} and corner_r ${variableExpr(d, "corner_r")}: after the merge they are 8 mm and 6 mm.`,
        demo: [{ command: "branch.merge", args: { source: "stiffer", target: "main" } }],
      },
      {
        title: "Start a branch that will conflict",
        hint: "In Versions & history press New branch (the branch icon in the Branches header), name it thin-plate, and stay on main.",
        body: "This branch starts from main as it is now, 8 mm thick. Staying on main lets you change main after the branch started: the situation that produces a conflict.",
        target: { selector: "button", name: "New branch", side: "left" },
        done: (_d, ui) => branchRow(ui, "thin-plate") && onBranch(ui, "main"),
        diagnose: (_d, ui) => (panelOpen(ui, "versions") ? (onBranch(ui, "main") ? "No branch thin-plate in the list yet." : "Stay on main for this step.") : "Open Versions & history."),
        demo: [{ command: "panel.versions" }, { command: "branch.create", args: { name: "thin-plate", switch: false } }],
      },
      {
        title: "On main: 10 mm thick",
        hint: "In Variables, change thickness to 10 mm.",
        body: "Say a load test on main showed the plate flexing: someone makes it 10 mm. The branch, started before this, knows nothing about it.",
        target: VARIABLES,
        done: (d, ui) => onBranch(ui, "main") && varMm(d, "thickness") === 10,
        diagnose: (d, ui) => branchHint(ui, "main") ?? `thickness is ${variableExpr(d, "thickness")}: make it 10 mm.`,
        demo: [setVar("thickness", "10 mm")],
      },
      switchTo("thin-plate", "Switch to thin-plate", "The branch still has the 8 mm it started with."),
      {
        title: "On the branch: 5 mm thick, 2 mm corners",
        hint: "In Variables, set thickness to 5 mm and corner_r to 2 mm.",
        body: "Someone else wants a lighter plate. thickness now differs on both sides since the branch started: a conflict. corner_r changed only here, so it will come across cleanly.",
        target: VARIABLES,
        done: (d, ui) => onBranch(ui, "thin-plate") && varMm(d, "thickness") === 5 && varMm(d, "corner_r") === 2,
        diagnose: (d, ui) => branchHint(ui, "thin-plate") ?? `thickness is ${variableExpr(d, "thickness")}, corner_r ${variableExpr(d, "corner_r")}: make them 5 mm and 2 mm.`,
        demo: [setVar("thickness", "5 mm"), setVar("corner_r", "2 mm")],
      },
      requestReview(
        "Thin plate",
        "5 mm plate and 2 mm corners to save weight.",
        "thin-plate",
        "Merge into main in Versions & history would keep the branch's value wherever the two disagree. A review lets you choose each conflicting value on purpose, and records the choice and who made it.",
      ),
      {
        title: "Open Changes: one conflict",
        hint: "In the review, open the Changes tab.",
        body: "Changes lists the conflict first, with both values and the original: main says 10 mm, thin-plate says 5 mm, the branch started at 8 mm. Below it, the changes that merge cleanly, such as corner_r.",
        target: reviewTab(/^Changes/),
        done: (_d, ui) => ui.visible({ selector: ".co-conflict" }),
        demo: [{ click: reviewTab(/^Changes/) }],
      },
      {
        title: "Keep main's 10 mm",
        hint: "Under the thickness conflict, choose main.",
        body: "Decide from the engineering, not the clock: the 10 mm came from a load test, the 5 mm from a weight estimate made before it. Keep 10 mm, and tell the branch's author why in the review's conversation.",
        target: { selector: '.co-choices .ui-radio-card:has(input[data-choice="ours"])', side: "left" },
        done: (_d, ui) => ui.visible({ selector: ".co-conflict.is-resolved" }),
        demo: [{ click: { selector: '.co-choices .ui-radio-card:has(input[data-choice="ours"])' } }],
      },
      mergeReview(
        (d) => varMm(d, "thickness") === 10 && varMm(d, "corner_r") === 2,
        "After the merge main has thickness 10 mm (your choice) and corner_r 2 mm (from the branch).",
        "Main now has 10 mm from your choice and 2 mm corners from the branch. Check the model after any merge: the values are right by construction, but a feature built on them can still fail, and that is for the person merging to catch.",
      ),
    ],
  },

  // ---------------------------------------------------------------- 5
  {
    id: "ver-review",
    title: "Request and complete a design review",
    summary: "Put a branch up for review, read it as a reviewer would (3D, changes, conversation), merge it, tidy up, and protect main.",
    minutes: 14,
    track: "versions",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["ver-merge"],
    tools: ["extrude"],
    setup: [modelPlate, roundCorners],
    steps: [
      {
        title: "What a review is for",
        hint: "Read what a design review does, then go on.",
        body: "A design review is a request to merge a branch, with everything needed to judge it in one place: the change in words, the change in 3D, the discussion and each reviewer's verdict. It catches mistakes while they are cheap, before drawings, suppliers and stock depend on them.",
        kind: "read",
        done: () => false,
      },
      newBranch("add-slot", "One branch per change keeps a review small. A reviewer can judge one slot in two minutes; a branch with five unrelated changes gets a quick approval and no real look.", { needsKernel: true }),
      cutSlot("add-slot"),
      requestReview(
        "Add a cable slot",
        "30 × 10 mm slot for the sensor cable, centred between the M6 holes. Please check the web between slot and holes.",
        "add-slot",
        "Write the description for the reviewer: what changed, why, and what you want checked. In a team you would also pick reviewers here, people with comment access to the document, and they are notified.",
      ),
      {
        title: "Read the merge checks",
        hint: "Read the merge box under the conversation.",
        body: "The checks say what holds the merge back: conflicts to resolve, reviewers still to answer, and branch protection. Here there are no conflicts and no reviewers were asked, so it is ready. On a protected main it would need at least one approval first.",
        kind: "read",
        target: { selector: ".co-merge-box", side: "left" },
        done: () => false,
      },
      {
        title: "Look at the change in 3D",
        hint: "Open the review's 3D tab.",
        body: "The 3D tab shows main and the branch together, with the removed material marked. Look at it the way the part will be made and used: is the web between slot and hole thick enough, does the slot break an edge it should not?",
        target: reviewTab("3D"),
        done: (_d, ui) => tabSelected(ui, "3D"),
        demo: [{ click: reviewTab("3D") }],
      },
      {
        title: "Read the Changes list",
        hint: "Open the Changes tab.",
        body: "The Changes tab lists every change the merge brings: here an added sketch and an added extrude, with their values. A reviewer reads both tabs: the 3D for intent, the list for numbers that a picture hides, such as a radius of 0.5 mm where 5 was meant.",
        target: reviewTab(/^Changes/),
        done: (_d, ui) => tabSelected(ui, /^Changes/),
        demo: [{ click: reviewTab(/^Changes/) }],
      },
      {
        title: "Comment on the review",
        hint: "On the Conversation tab, write “Web to the holes is 9.7 mm: fine for M6.” in the comment box and press Comment.",
        body: "Discuss the change on the review, not in a chat elsewhere: the reasoning then stays with the change for good, and whoever finds this slot next year can read why it is there and who agreed.",
        target: { selector: "textarea", name: "Comment on this review", side: "left" },
        done: (_d, ui) => ui.visible({ selector: ".co-tl-comment", name: /9\.7 mm/ }),
        demo: [
          { click: reviewTab(/^Conversation/) },
          {
            run: async (c) => {
              const id = await reviewIdByTitle(c, "Add a cable slot");
              await api("POST", `/documents/${encodeURIComponent(docIdOf(c))}/comments`, { body: "Web to the holes is 9.7 mm: fine for M6.", anchor: { review_id: id } });
              (await import("../../collab/bus")).changed("comments");
            },
          },
        ],
      },
      {
        title: "Approvals",
        hint: "Read how approvals work, then go on.",
        body: "Reviewers answer with Approve or Request changes, each with an optional comment, and can change their mind: the latest verdict counts. You cannot approve your own review. Merge waits for every reviewer asked; Merge anyway overrides waiting reviews, but never conflicts or a protected branch, which needs at least one approval.",
        kind: "read",
        done: () => false,
      },
      mergeReview(hasSlot, "main should have the Cable slot after the merge.", "The review becomes Merged, main gets the slot as one change, and the review keeps the record: who asked, what was said, who merged and when."),
      {
        title: "Delete the merged branch",
        hint: "In the merged review, press Delete branch add-slot and confirm.",
        body: "A merged branch has done its job. Deleting it keeps the branch list in Versions & history short; its history, versions and this review all stay readable.",
        target: btn("Delete branch add-slot"),
        // The merged review's own note can lag behind (it reads the page's branch list): Versions & history reloads it.
        done: (_d, ui) => ui.visible({ selector: ".co-merge-box .co-hint", name: /add-slot was deleted/ }) || (branchRow(ui, "main") && !branchRow(ui, "add-slot")),
        diagnose: (_d, ui) => (panelOpen(ui, "versions") ? "add-slot is still in the branch list." : "Open Versions & history to check the branch list."),
        demo: [pressing(btn("Delete branch add-slot")), pressing({ selector: '[role="dialog"] button, [role="alertdialog"] button', name: "Delete branch" }), { run: () => sleep(1500) }, { command: "panel.versions" }],
      },
      {
        title: "Protect main",
        hint: "In Versions & history, right-click main and choose Protect.",
        body: "On a protected branch, changes arrive through reviews, and a review needs at least one approval to merge. Protect main as soon as a second person works on the design: it turns “please look at this” from a habit into a rule.",
        target: { selector: ".co-branch-row", name: /^main/, side: "left" },
        done: (_d, ui) => ui.visible({ selector: '.co-branch-row [aria-label="Protected"]' }),
        demo: [{ command: "panel.versions" }, { command: "branch.protect", args: { name: "main", protected: true } }],
      },
    ],
  },

  // ---------------------------------------------------------------- 6
  {
    id: "ver-release",
    title: "Release a design with a revision",
    summary: "Release the plate as revision A with a part number, change it, release revision B, and mark A obsolete.",
    minutes: 14,
    track: "versions",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["ver-save-compare"],
    tools: ["variables"],
    setup: [modelPlate, roundCorners],
    steps: [
      {
        title: "Versions, releases and revisions",
        hint: "Read the difference, then go on.",
        body: "A version is a snapshot for the design team. A release is a promise to everyone else: this item, at this revision, is approved to make. It pins a version, gives each item a part number and a revision letter (A, B, C…), and goes through approvers. Released revisions never change; a new design is a new revision.",
        kind: "read",
        done: () => false,
      },
      { ...openReleases, needsKernel: true },
      {
        title: "Start a new release",
        hint: "In Releases, press New release.",
        body: "The form releases from a saved version, or saves one for you from the branch as it is now. Either way the release points at geometry that cannot change afterwards.",
        target: btn("New release"),
        done: (_d, ui) => ui.visible({ selector: ".co-release-dialog" }),
        demo: [{ command: "release.create" }],
      },
      {
        title: "Choose the item and its part number",
        hint: "Tick Component 1, type TH-1001 as its part number, title the release “Mounting plate, first release” and note “6 mm plate, 4 mm corners”.",
        body: "The part number names the item for purchasing and stores; the revision says which design of it. Leave the revision empty and it is the next letter, here A. Release a Component as one item, or open it to release each part separately.",
        target: { selector: ".co-release-dialog .release-pick label.ui-checkbox", side: "right" },
        done: (_d, ui) => ui.visible({ selector: ".co-release-dialog .release-pick.is-on" }),
        demo: [{ run: () => fillRelease({ partNumber: "TH-1001", title: "Mounting plate, first release", notes: "6 mm plate, 4 mm corners." }) }],
      },
      {
        title: "Review the release",
        hint: "Press Review release.",
        body: "The summary says exactly what will be locked: which version, which items, their part numbers and revisions, and who must approve. With no approvers, as here, it is released at once; in a team you would name the people who sign it off.",
        target: btn("Review release"),
        done: (_d, ui) => ui.visible({ selector: ".co-release-confirm" }),
        demo: [pressing(btn("Review release"))],
      },
      {
        title: "Create it",
        hint: "Press Create version and release.",
        body: "Thrivima saves the version, then releases revision A from it. From now on, “TH-1001 rev A” means this plate and nothing else, whatever happens to main.",
        target: btn("Create version and release"),
        done: (_d, ui) => releaseCard(ui, "Mounting plate, first release", "Released"),
        demo: [pressing(btn("Create version and release"))],
      },
      {
        title: "Change the design: 8 mm thick",
        hint: "In Variables, change thickness to 8 mm.",
        body: "Work goes on after a release: main moves, revision A does not. In a team this change would come through a reviewed branch; the release lesson keeps it short.",
        target: VARIABLES,
        done: (d) => varMm(d, "thickness") === 8,
        diagnose: (d) => `thickness is ${variableExpr(d, "thickness")}: make it 8 mm.`,
        demo: [setVar("thickness", "8 mm")],
      },
      releaseStep("Release revision B", { title: "Mounting plate, 8 mm", notes: "Thickness 6 to 8 mm for stiffness.", revision: "B" }, "rev B", "Same item, next letter: B. The part number carries over because the plate still fits where A fitted. If it no longer did, it would need a new part number, not just a new revision."),
      {
        title: "See the revisions by part",
        hint: "At the top of Releases, choose By part.",
        body: "By part lists each item's revisions in order and marks the current one. This is the view purchasing and production need: which revision to make today, and what came before it.",
        target: { selector: ".co-releases .ui-segmented-item", name: "By part", side: "left" },
        done: (_d, ui) => ui.visible({ selector: ".co-rev-row", name: /^Rev B, Released, current/ }),
        demo: [{ click: { selector: ".co-releases .ui-segmented-item", name: "By part" } }],
      },
      {
        title: "When is A obsolete?",
        hint: "Read when to obsolete a revision, then go on.",
        body: "A stays released until someone decides it must not be made any more. If old A plates in stock can still be used, leave A alone. If A is unsafe or will not fit, mark it obsolete: drawings and BOMs then show it as obsolete, which tells everyone to stop using it.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Mark revision A obsolete",
        hint: "Choose Releases at the top, press Mark obsolete on “Mounting plate, first release” and confirm.",
        body: "Obsolete is final and recorded: who did it and when. The release and its version stay in the history, so an old A plate found on a shelf can still be traced to its exact geometry.",
        target: { selector: 'li.release[aria-label^="Mounting plate, first release"] button', name: "Mark obsolete", side: "left" },
        done: (_d, ui) => releaseCard(ui, "Mounting plate, first release", "Obsolete"),
        demo: [
          { click: { selector: ".co-releases .ui-segmented-item", name: "Releases" } },
          pressing({ selector: 'li.release[aria-label^="Mounting plate, first release"] button', name: "Mark obsolete" }),
          pressing({ selector: '[role="dialog"] button, [role="alertdialog"] button', name: "Mark obsolete" }),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- 7
  {
    id: "ver-team-project",
    title: "Project: an engineering change, start to finish",
    summary: "The whole workflow on one part: release revision A, make a change on a branch, review and merge it, release revision B, then start the next change.",
    minutes: 20,
    track: "versions",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["ver-review", "ver-release"],
    tools: ["variables", "extrude", "fillet"],
    steps: [
      {
        title: "The brief",
        hint: "Read the brief, then start.",
        body: "A sensor plate, 80 × 50 mm with two M6 clearance holes, goes to production as TH-2001 rev A. Then the field reports it flexing: engineering change ECO-1 makes it 8 mm thick, on its own branch, reviewed before it reaches main, and released as rev B. In a team main would be protected and a colleague would approve; working alone, you play both parts.",
        kind: "read",
        done: () => false,
      },
      modelPlate,
      roundCorners,
      releaseStep("Release revision A", { partNumber: "TH-2001", revision: "A", title: "Sensor plate, first release", notes: "6 mm plate, 4 mm corners." }, "rev A", "Release before anyone makes parts: production, quotes and drawings then refer to TH-2001 rev A, a design that cannot change under them."),
      newBranch("eco-1-stiffer", "Each engineering change gets its own branch, named after the change order, so the review, the merge and the next release all trace back to ECO-1."),
      {
        title: "Make the change: 8 mm thick",
        hint: "In Variables, change thickness to 8 mm.",
        body: "Make only the change the ECO asks for. Anything else you notice goes on its own branch: a review should approve one decision, and a revision should mean one thing.",
        target: VARIABLES,
        done: (d, ui) => onBranch(ui, "eco-1-stiffer") && varMm(d, "thickness") === 8,
        diagnose: (d, ui) => branchHint(ui, "eco-1-stiffer") ?? `thickness is ${variableExpr(d, "thickness")}: make it 8 mm.`,
        demo: [setVar("thickness", "8 mm")],
      },
      requestReview("ECO-1: 8 mm plate", "Field reports of flexing: thickness 6 to 8 mm. Fit unchanged, same part number.", "eco-1-stiffer", "Say what changed, why, and whether it still fits: the reviewer decides from that whether this is a new revision (it fits where A fitted) or a new part number."),
      {
        title: "Check the change in 3D",
        hint: "Open the review's 3D tab.",
        body: "An even layer of added material and nothing else: exactly the ECO. If the 3D showed more, the branch carries something the ECO did not ask for, and the review should stop there.",
        target: reviewTab("3D"),
        done: (_d, ui) => tabSelected(ui, "3D"),
        demo: [{ click: reviewTab("3D") }],
      },
      mergeReview((d) => varMm(d, "thickness") === 8, "After the merge main has thickness 8 mm.", "Main now has the 8 mm plate, and the review records who asked, who merged and when: the trail an auditor or a customer may ask for."),
      releaseStep("Release revision B", { title: "Sensor plate, ECO-1", notes: "ECO-1: thickness 6 to 8 mm.", revision: "B" }, "rev B", "Rev B of TH-2001, from main as merged. Name the ECO in the notes so the revision history explains itself."),
      {
        title: "Check the revision history",
        hint: "At the top of Releases, choose By part.",
        body: "TH-2001 now has A and B, with B current. Revision A stays released: plates already made are still good, so nobody needs to scrap them.",
        target: { selector: ".co-releases .ui-segmented-item", name: "By part", side: "left" },
        done: (_d, ui) => ui.visible({ selector: ".co-rev-row", name: /^Rev B, Released, current/ }),
        demo: [{ click: { selector: ".co-releases .ui-segmented-item", name: "By part" } }],
      },
      newBranch("eco-2-corners", "The next change arrives: ECO-2 asks for 6 mm corners to stop the corners chipping in handling. Same workflow: its own branch from main."),
      {
        title: "Change the design: 6 mm corners",
        hint: "In Variables, change corner_r to 6 mm.",
        body: "The change is on eco-2-corners, ready for its own review and rev C. Main and rev B are untouched until it is approved and merged.",
        target: VARIABLES,
        done: (d, ui) => onBranch(ui, "eco-2-corners") && varMm(d, "corner_r") === 6,
        diagnose: (d, ui) => branchHint(ui, "eco-2-corners") ?? `corner_r is ${variableExpr(d, "corner_r")}: make it 6 mm.`,
        demo: [setVar("corner_r", "6 mm")],
      },
    ],
  },
];
