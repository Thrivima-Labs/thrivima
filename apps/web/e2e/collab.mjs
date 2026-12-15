// @e2e-modes: local server
// E2E (S6, plan section 4.10, Rounds 1 and 2): the collaboration panels in the dock.
//   1  every document panel docks beside the canvas at 1440 px (never over
//      it), takes focus when it opens, closes on Esc and hands focus back to
//      its rail button, whose aria-expanded follows
//   2  CO-2: main at 15 mm, a branch at 30 mm; the conflict is worded by
//      feature and tab, Merge waits for a choice, and the merge lands 30 mm
//   3  history shows people by name and survives a reload
//   8  the 3D diff closes on Esc and its legend leaves out zero entries
//   10 no native dialogs under collab/** and no UUIDs in panel text
// Round 2 (critics and M2):
//   the notification list is drawn where it is (not clipped by the header)
//     and a review-request notification opens that review (acceptance 6)
//   a sketch dimension conflict names the dimension and shows main, branch
//     and original values in mm, never "Edited geometry"
//   4  @ autocompletes people, the mention renders as a chip and notifies Bob
//   a comment on a face reads "… face of Extrude 1" and has a pin on the model
//   7  Close review asks for confirmation
//   UX-B every collaboration object opens a context menu inside the window
//     (right-click and Shift+F10) and Esc hands focus back; a menu item runs
//     its command (Compare with current)
//   5  Share changes a role, removes access (Undo gives it back), makes and
//     revokes a link
//   9  Team: a member is added and removed, an invitation revoked, and an SSO
//     error shows on the Issuer URL field
// Round 3 (M3):
//   merge checks say "1 review pending" and offer Merge anyway (held by the conflict)
//   7  Bob approves with a comment from the Review composer; Ada sees one
//      conversation entry with both, and the reviews check names him
//   8  the 3D diff has Overlay, Side by side (the cameras move together),
//      Before and After, keeps focus inside, and a change lights up on hover
//   a branch row names its last editor and has a … menu; a version opens
//   read-only and Restore puts the branch back
//   a release goes through its candidate table and confirmation; the next one
//   starts from the last part number at revision B; By part lists revisions
// Round 4 (server gaps):
//   a verdict without a comment reaches the author's open review live, and
//   the conversation keeps every verdict (changes requested, then approved)
//   Team: Last active comes from the server; Resend copies the invitation's
//   own sign-up link when the server sends no email
// Server mode also saves a version and makes the branch through the panel's
// popovers, and replies to a comment inline. Local mode checks the dock, the
// history kept on this computer and its context menu.
// Usage: node e2e/collab.mjs [url] [outDir] [serverLog]
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { api, args, assert, finish, launch, newPage, shot, step, waitUntil, watch } from "./lib/common.mjs";
import * as co from "./lib/collab.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as shell from "./lib/shell.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const { url } = args();
const { browser, page } = await launch();
const server = await shell.serverMode(url);
const result = server ? await serverRun() : await localRun();
nativeDialogs();
await finish(browser, result);

// ---------------------------------------------------------------- server mode

async function serverRun() {
  step("Ada makes a plate; Bob edits it");
  await shell.register(page, url, { name: "Ada Lovelace", prefix: "ada" });
  const docId = await shell.newDocument(page);
  await shell.waitLive(page);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
  const bob = await newPage(browser, { label: "Bob" });
  await shell.register(bob, url, { name: "Bob Builder", prefix: "bob" });
  const bobUser = await co.currentUser(bob);
  await co.shareWith(page, docId, bobUser.email, "editor");
  await co.setFeatureParam(bob, docId, "main", "Extrude 1", "depth", "12 mm");
  const thread = await co.postComment(page, docId, `@[${bobUser.name}](user:${bobUser.id}) is 12 mm enough?`);
  await co.postComment(bob, docId, "It bends under load; I'd go deeper.", { parentId: thread.id });

  step("1: each panel docks, takes focus and closes on Esc");
  await page.reload();
  await shell.waitLive(page);
  const docking = [];
  for (const label of ["Versions & history", "Reviews", "Releases", "Comments"]) docking.push(await dockCheck(label));
  await shot(page, "c1-docked");

  step("versions and branches through the panel's popovers");
  await openPanel("Versions & history");
  await page.getByRole("button", { name: "Save version", exact: true }).first().click();
  await page.getByLabel("Version name").fill("V1");
  await page.getByLabel("Version name").press("Enter");
  await page.locator(".co-version-row", { hasText: "V1" }).first().waitFor();
  await page.getByRole("button", { name: "New branch", exact: true }).click();
  await page.getByLabel("Branch name").fill("deeper");
  await page.getByLabel("Branch name").press("Enter");
  await waitUntil(() => /#\/d\/[^/]+\/deeper(\/|$)/.test(page.url()), { timeout: 15000, message: "the deeper branch to open" });
  await shell.waitLive(page);

  step("2: CO-2, main at 15 mm and deeper at 30 mm");
  await co.setFeatureParam(page, docId, "main", "Extrude 1", "depth", "15 mm");
  await co.setFeatureParam(page, docId, "deeper", "Extrude 1", "depth", "30 mm");
  await openPanel("Reviews");
  await co.requestReview(page, "Deeper plate");
  const titleFocused = await page.evaluate(() => !!document.activeElement?.classList.contains("co-review-title"));
  assert(titleFocused, "a review takes focus on its title when it opens", titleFocused);
  await page.keyboard.press("Escape");
  await page.locator("[data-review]").first().waitFor();
  const rowFocused = await page.evaluate(() => document.activeElement?.hasAttribute("data-review") ?? false);
  const reviewsOpen = await page.getByRole("region", { name: "Reviews", exact: true }).isVisible();
  assert(rowFocused && reviewsOpen, "Esc in a review backs out to the list, focus on its row, and the panel stays", { rowFocused, reviewsOpen });
  await co.openReview(page, "Deeper plate");
  const conflicts = await co.conflictTexts(page);
  const conflict = conflicts.join("\n");
  assert(conflicts.length === 1, "one conflict", conflicts);
  assert(/Depth/.test(conflict) && /Extrude 1/.test(conflict) && /Component 1/.test(conflict), "the conflict names the parameter, feature and tab", conflict);
  assert(/15 mm/.test(conflict) && /30 mm/.test(conflict) && /12 mm/.test(conflict), "it shows main, branch and base values", conflict);
  assert(!/\bf[a-z0-9]{10,}\b/.test(conflict) && !UUID.test(conflict), "no ids in the conflict", conflict);
  const radios = await page.locator(".co-conflict").first().getByRole("radio").count();
  assert(radios === 3, "the values are a radio group of 3", radios);
  assert(!(await co.mergeEnabled(page)), "Merge waits for a resolution", "enabled");
  await shot(page, "c2-conflict");
  await co.resolveConflict(page, 0, "deeper");
  await waitUntil(() => co.mergeEnabled(page), { timeout: 5000, message: "Merge to enable" }).catch(() => {});
  assert(await co.mergeEnabled(page), "Merge is enabled once every conflict is resolved", "disabled");
  const changes = await co.diffRows(page);
  assert(changes.some((r) => /30 mm/.test(r)), "Changes shows the chosen value", changes);
  await shot(page, "c3-resolved");

  step("8: the 3D diff closes on Esc; its legend leaves out zero entries");
  // main (15 mm) to deeper (30 mm) only adds material: no "removed" entry.
  await co.open3dDiff(page);
  const legend = await co.diffLegend(page);
  assert(/added/.test(legend) && !/removed/.test(legend), "the legend shows the added volume and leaves out the empty removed entry", legend);
  await shot(page, "c3-3d-diff");
  const diff3d = await diffModes();
  await page.keyboard.press("Escape");
  await co.diffDialog(page).waitFor({ state: "hidden" });
  const reviewStays = await page.locator(".co-review-title").isVisible();
  assert(reviewStays, "Esc closes the 3D diff and the review stays open behind it", reviewStays);

  await co.merge(page, "main");
  await shell.waitLive(page);
  const depth = await waitUntil(
    async () => {
      const d = await co.branchDoc(page, docId, "main");
      const ps1 = Object.values(d.tabs).find((t) => t.kind.type === "part_studio");
      const f = Object.values(ps1.kind.features).find((x) => x.name === "Extrude 1");
      return f?.params?.depth?.v === "30 mm" ? f.params.depth.v : null;
    },
    { timeout: 10000, message: "main to take 30 mm" },
  ).catch(() => "not 30 mm");
  assert(depth === "30 mm", "main has the branch's 30 mm after the merge", depth);
  assert((await co.mergedReviewCount(page, docId)) === 1, "the review is merged", "not merged");

  step("3: history shows names and survives a reload");
  const before = await historyCheck("before reload");
  await page.reload();
  await shell.waitLive(page);
  const after = await historyCheck("after reload");
  await shot(page, "c4-history");

  step("comments: reply inline, mentions as names");
  await openPanel("Comments");
  await page.locator(".co-thread").first().waitFor();
  await page.locator(".co-thread").first().getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByLabel(/^Reply to/).fill("Merged at 30 mm.");
  await page.locator(".co-thread").first().getByRole("button", { name: "Reply", exact: true }).last().click();
  await page.locator(".co-reply", { hasText: "Merged at 30 mm." }).waitFor({ timeout: 10000 });
  const mention = await page.locator(".co-mention").first().innerText();
  assert(mention === "@Bob Builder", "a mention reads as the person's name", mention);

  step("Esc backs out of composers one level at a time");
  await page.locator(".co-thread").first().getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByLabel(/^Reply to/).press("Escape");
  // Focus returns once the Reply button is back, a frame later.
  const onReply = await waitUntil(async () => {
    const id = await page.evaluate(() => document.activeElement?.id ?? "");
    return /^co-reply-/.test(id) ? id : null;
  }, { timeout: 2000, message: "focus on the Reply button" }).catch(() => page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? ""));
  assert(/^co-reply-/.test(onReply), "Esc in a reply closes it and focus returns to its Reply button", onReply);
  await page.getByLabel("New comment").fill("A draft");
  await page.getByLabel("New comment").press("Escape");
  const draftKept = await page.getByLabel("New comment").inputValue();
  const commentsOpen = await page.getByRole("region", { name: "Comments", exact: true }).isVisible();
  assert(draftKept === "A draft" && commentsOpen, "Esc in a draft leaves the field and keeps the draft and the panel", { draftKept, commentsOpen });
  await page.keyboard.press("Escape");
  await page.getByRole("region", { name: "Comments", exact: true }).waitFor({ state: "hidden" });

  const round2 = await roundTwo({ docId, bob, bobUser });

  step("10: no UUIDs in panel text");
  const texts = {};
  for (const label of ["Versions & history", "Reviews", "Releases", "Comments"]) {
    await openPanel(label);
    await page.waitForTimeout(600);
    texts[label] = await page.locator("[data-dock-panel]").innerText();
    assert(!UUID.test(texts[label]), `no UUID in ${label}`, texts[label].match(UUID)?.[0]);
  }
  const team = await teamChecks({ bob, bobUser });
  await bob.close();
  const round3 = await roundThree({ docId });
  return { docId, docking, conflict, changes, legend, diff3d, depth, history: { before, after }, round2, round3, team };
}

// ---------------------------------------------------------------- Round 2

/** Opens a menu on `target`, checks it, closes it with Esc; records its items in `menus[name]`. */
async function menuCheck(menus, name, target, opts) {
  const m = await co.contextMenu(page, target, opts);
  const back = await co.closeMenu(page, target);
  assert(m.items.length >= 1 && m.inside && back, `UX-B ${name}: a context menu with items opens inside the window, and Esc gives focus back`, { ...m, back });
  menus[name] = m.items;
}

async function roundTwo({ docId, bob, bobUser }) {
  step("critical: a sketch dimension conflict names the dimension and shows its values");
  const base = await co.addSketchDimension(page, docId, "main", "Sketch 1");
  await co.createBranch(page, docId, "wider");
  await co.setSketchDimension(page, docId, "main", "Sketch 1", base, base + 5);
  await co.setSketchDimension(page, docId, "wider", "Sketch 1", base, base + 10);
  await co.createReview(page, docId, { title: "Wider plate", source: "wider", reviewers: [bobUser.id] });
  await page.reload();
  await shell.waitLive(page);
  await openPanel("Reviews");
  await co.openReview(page, "Wider plate");
  const texts = await co.conflictTexts(page);
  const sketch = texts.find((t) => /Sketch 1/.test(t)) ?? texts.join("\n");
  const mm = (n) => new RegExp(`\\b${n} mm`);
  assert(/Width/.test(sketch) && mm(base + 5).test(sketch) && mm(base + 10).test(sketch) && mm(base).test(sketch), "the sketch conflict names Width and shows main, wider and original values in mm", sketch);
  assert(!/Edited geometry/.test(texts.join("\n")), "no conflict reads 'Edited geometry'", texts);
  await shot(page, "c5-sketch-conflict");

  step("critical: Bob's notification list is visible and opens the review it announces (6)");
  await bob.goto(`${url}#/`);
  const rows = await co.notifications(bob);
  const seen = await co.notificationVisibility(bob);
  assert(seen.inside, "the notification list is drawn where it is, not clipped under the header", seen);
  assert(rows.some((r) => /mentioned you/.test(r)), "Bob was told about the mention", rows);
  assert(rows.some((r) => /review/.test(r) && /Wider plate/.test(r)), "Bob was asked to review Wider plate", rows);
  await shot(bob, "c6-notifications");
  await bob.locator(".notif-row", { hasText: "Wider plate" }).first().click();
  const opened = await bob
    .locator(".co-review-title", { hasText: "Wider plate" })
    .waitFor({ timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  assert(opened, "a review-request notification opens that review", bob.url());

  step("merge checks: a pending review holds the merge back, and Merge anyway is offered");
  await co.reviewTab(page, "Conversation");
  const checks = await page.locator(".co-merge-checks .co-check").allInnerTexts();
  assert(checks.some((t) => /1 review pending/.test(t)), "a check says 1 review pending", checks);
  assert(checks.some((t) => /conflict to resolve/.test(t)), "a check says a conflict is unresolved", checks);
  const anyway = page.getByRole("button", { name: "Merge anyway" });
  assert(await anyway.isVisible(), "Merge anyway is offered while a review is pending", "hidden");
  const anywayWhy = (await anyway.getAttribute("aria-disabled")) === "true" || (await anyway.isDisabled());
  assert(anywayWhy, "Merge anyway still waits for the conflict", "enabled");
  await shot(page, "c6-merge-checks");

  step("Round 4: a verdict without a comment arrives live in Ada's open review");
  const wider = (await api(page, "GET", `/documents/${docId}/reviews?status=open`)).find((r) => r.title === "Wider plate");
  await api(bob, "POST", `/documents/${docId}/reviews/${wider.id}/request-changes`, {});
  const live = await page
    .locator(".co-tl-verdict", { hasText: "requested changes" })
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  assert(live, "Bob's change request shows in Ada's conversation without a reload", await page.locator(".co-timeline").innerText().catch(() => ""));
  const held = await page.locator(".co-merge-checks .co-check").allInnerTexts();
  assert(held.some((t) => /Bob Builder/.test(t) && /changes/i.test(t)), "the reviews check follows live too", held);

  step("7: Bob approves with a comment; Ada sees the approval and its comment in the conversation");
  const composer = bob.locator(".co-review-composer");
  await composer.getByRole("radio", { name: "Approve", exact: true }).click();
  await bob.getByLabel("Approval comment").fill("Looks good to me: the second bolt row clears.");
  await composer.getByRole("button", { name: "Approve", exact: true }).click();
  await bob.locator(".co-tl-verdict", { hasText: "Looks good to me" }).waitFor({ timeout: 10000 });
  const verdict = await page
    .locator(".co-tl-verdict", { hasText: "Looks good to me" })
    .waitFor({ timeout: 10000 })
    .then(() => page.locator(".co-tl-verdict", { hasText: "Looks good to me" }).innerText())
    .catch(() => "");
  assert(/Bob Builder approved/.test(verdict) && /Looks good to me/.test(verdict), "the approval and its comment arrive live as one entry in Ada's conversation", verdict);
  const verdicts = await page.locator(".co-tl-verdict").allInnerTexts();
  assert(verdicts.length === 2 && /requested changes/.test(verdicts[0]) && /approved/.test(verdicts[1]), "the conversation keeps both verdicts, in order", verdicts);
  const after7 = await page.locator(".co-merge-checks .co-check").allInnerTexts();
  assert(after7.some((t) => /Approved by Bob Builder/.test(t)), "the reviews check names the approver", after7);
  const bobHasComposer = await bob.locator(".co-review-composer").count();
  const adaHasComposer = await page.locator(".co-review-composer").count();
  assert(bobHasComposer === 1 && adaHasComposer === 0, "the Review composer is for reviewers, not the author", { bobHasComposer, adaHasComposer });
  await shot(page, "c6-conversation");

  step("7: Close review asks first");
  await page.getByRole("button", { name: "Close review", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Close this review?" });
  const asked = await confirm
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  assert(asked, "Close review asks for confirmation", asked);
  await confirm.getByRole("button", { name: "Close review", exact: true }).click();
  await waitUntil(async () => (await api(page, "GET", `/documents/${docId}/reviews?status=closed`)).some((r) => r.title === "Wider plate"), { timeout: 10000, message: "the review to close" });

  step("4: @ autocompletes people, the mention is a chip and notifies Bob; the comment has an anchor and a pin");
  await openPanel("Comments");
  await vp.clickAt(page, 0, -10);
  await waitUntil(async () => /face/i.test((await page.getByLabel("New comment").getAttribute("placeholder")) ?? ""), { timeout: 5000, message: "the face to be named in the composer" }).catch(() => {});
  const placeholder = (await page.getByLabel("New comment").getAttribute("placeholder")) ?? "";
  const field = page.getByLabel("New comment");
  await field.click();
  await field.pressSequentially("Please check @Bo");
  const option = page.locator(".co-mention-list [role=option]", { hasText: "Bob Builder" });
  const listed = await option
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  assert(listed, "typing @Bo lists Bob Builder", listed);
  await shot(page, "c7-mention-autocomplete");
  await field.press("Enter");
  await field.pressSequentially("the edge margin.");
  await field.press("Control+Enter");
  const posted = page.locator(".co-thread", { hasText: "the edge margin" }).first();
  await posted.waitFor({ timeout: 10000 });
  const chip = await posted.locator(".co-mention").first().innerText();
  assert(chip === "@Bob Builder", "the mention renders as a chip with the person's name", chip);
  const anchor = await posted.locator(".co-anchor").innerText().catch(() => "");
  assert(/face of Extrude 1/i.test(anchor) && /face of Extrude 1/i.test(placeholder), "the composer and the thread name the face (… face of Extrude 1)", { placeholder, anchor });
  const pin = page.locator(".co-pin").last();
  await pin.waitFor({ timeout: 5000 }).catch(() => {});
  const pinSeen = await pin.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === el || el.contains(hit));
  }).catch(() => false);
  assert(pinSeen, "the thread has a numbered pin on the model, visible where it is drawn", pinSeen);
  await shot(page, "c8-comment-pin");
  await bob.reload();
  const bobRows = await co.notifications(bob);
  assert(bobRows.some((r) => /mentioned you/.test(r) && /edge margin/.test(r)), "the mention notifies Bob (two users)", bobRows);
  await bob.keyboard.press("Escape");

  step("UX-B: every collaboration object has a context menu");
  const menus = {};
  await menuCheck(menus, "comment thread", posted);
  await menuCheck(menus, "comment thread, Shift+F10", posted, { key: true });
  await openPanel("Versions & history");
  await page.locator(".co-history-row").nth(1).waitFor();
  await menuCheck(menus, "history entry", page.locator(".co-history-row").nth(1));
  await menuCheck(menus, "version", page.locator(".co-version-row").first());
  await menuCheck(menus, "branch", page.locator(".co-branch-row").nth(1));
  await co.contextMenu(page, page.locator(".co-history-row").nth(1));
  await co.chooseMenuItem(page, "Compare with current");
  const compared = await page
    .locator(".co-compare")
    .first()
    .waitFor({ timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  assert(compared, "a menu item runs its command: Compare with current shows the comparison", compared);
  await openPanel("Reviews");
  // The panel stays on the review it showed last; its list is one step back.
  const back = page.getByRole("button", { name: "All reviews", exact: true });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("radio", { name: "Closed", exact: true }).or(page.getByRole("button", { name: "Closed", exact: true })).first().click();
  await page.locator("[data-review]").first().waitFor();
  await menuCheck(menus, "review", page.locator("[data-review]").first());
  const v1 = (await api(page, "GET", `/documents/${docId}/versions`)).find((v) => v.name === "V1");
  await co.createRelease(page, docId, { versionId: v1.id, title: "Initial release", partNumber: "GC-1001" });
  await openPanel("Releases");
  await page.locator("[data-release]").first().waitFor({ timeout: 10000 });
  await menuCheck(menus, "release", page.locator("[data-release]").first());
  assert(menus["comment thread"].includes("Resolve") && menus["history entry"].includes("Restore to this change") && menus.branch.some((i) => /Switch to branch/.test(i)), "the menus offer each object's own actions", menus);

  step("5: Share changes a role, removes access with Undo, makes and revokes a link");
  const roleOf = async () => (await api(page, "GET", `/documents/${docId}/permissions`)).document.find((e) => e.principal_id === bobUser.id)?.role ?? null;
  await page.getByRole("button", { name: "Share", exact: true }).first().click();
  const share = page.getByRole("dialog", { name: "Share" });
  await share.waitFor();
  await share.getByRole("button", { name: /^Role of Bob Builder/ }).click();
  await page.getByRole("menuitemradio", { name: "Can view" }).click();
  await waitUntil(async () => (await roleOf()) === "viewer", { timeout: 10000, message: "Bob to become a viewer" }).catch(() => {});
  assert((await roleOf()) === "viewer", "a role changes from editor to viewer", await roleOf());
  await shot(page, "c9-share");
  await share.getByRole("button", { name: /^Role of Bob Builder/ }).click();
  await page.getByRole("menuitem", { name: "Remove access" }).click();
  await waitUntil(async () => (await roleOf()) === null, { timeout: 10000, message: "Bob's access to go" }).catch(() => {});
  assert((await roleOf()) === null, "access is removed", await roleOf());
  await share.getByRole("button", { name: /^Undo/ }).first().click();
  await waitUntil(async () => (await roleOf()) === "viewer", { timeout: 10000, message: "Undo to give the access back" }).catch(() => {});
  assert((await roleOf()) === "viewer", "Undo gives the access back", await roleOf());
  await share.getByRole("button", { name: "Create and copy link" }).click();
  await share.locator(".co-share-linkrow").first().waitFor({ timeout: 10000 });
  const linkCount = async () => (await api(page, "GET", `/documents/${docId}/share-links`)).length;
  assert((await linkCount()) === 1, "a link is created and listed", await linkCount());
  await share.locator(".co-share-linkrow").first().getByRole("button", { name: /^Revoke/ }).click();
  const revokeAsk = page.getByRole("dialog", { name: "Revoke this link?" });
  await revokeAsk.getByRole("button", { name: "Revoke link" }).click();
  await waitUntil(async () => (await linkCount()) === 0, { timeout: 10000, message: "the link to be revoked" }).catch(() => {});
  assert((await linkCount()) === 0, "a link is revoked after confirmation", await linkCount());
  // Esc closes the dialog on top: wait until the confirmation has gone before closing Share.
  await revokeAsk.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.locator(".co-share").waitFor({ state: "detached" });
  return { sketch, rows, chip, anchor, menus };
}

async function teamChecks({ bob, bobUser }) {
  step("9: Team: add and remove a member, revoke an invitation, an SSO error on the Issuer URL");
  await co.teamPage(page, url, "members");
  const header = await page.locator(".sh-header").count();
  const search = await page.locator(".sh-header").getByRole("button", { name: /^Search (documents and )?commands/ }).count();
  assert(header === 1 && !(await page.locator(".topbar").count()), "Team uses the shared app header, not the legacy top bar", header);
  assert(search === 1, "the Team page's header keeps the global search", search);
  await page.getByRole("button", { name: "Invite people" }).first().click();
  const invite = page.getByRole("dialog", { name: /Invite people to/ });
  await invite.getByLabel("Email addresses").fill(`${bobUser.email}, nobody${Date.now()}@example.com`);
  const chips = await invite.locator(".ad-chip").count();
  assert(chips === 2, "each pasted address shows as a chip", chips);
  await invite.getByRole("button", { name: /^Invite/ }).click();
  const bobRow = page.locator(".ad-member-row", { hasText: "Bob Builder" });
  await bobRow.waitFor({ timeout: 10000 });
  await page.locator(".ad-invite-row").first().waitFor({ timeout: 10000 });
  await shot(page, "c10-team");
  const menus = {};
  await menuCheck(menus, "team member", bobRow);
  const memberMenu = await co.memberMenuItems(page, "Bob Builder");
  assert(memberMenu.some((t) => /^Transfer ownership/.test(t)), "an owner can transfer ownership from a member's menu", memberMenu);
  step("Round 4: Last active comes from the server; Resend hands over the invitation's own link");
  const seen = (await bobRow.innerText()).replace(/\s+/g, " ");
  assert(!/No activity recorded/.test(seen) && /ago|now|today/i.test(seen), "Bob's row says when he was last active", seen);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
  const resend = page.locator(".ad-invite-row").first().getByRole("button", { name: /^Resend/ });
  assert(await resend.isEnabled(), "Resend is enabled", "disabled");
  await resend.click();
  const told = await page
    .locator(".ui-toast, [role=status]", { hasText: "Sign-up link copied" })
    .first()
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  assert(told, "Resend says the link was copied (this server sends no email)", told);
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert(/\?signup=nobody\d+%40example\.com$/.test(link), "the copied link fills in the invited address", link);

  step("Team: a team's page adds and removes a member");
  const focused = await co.teamNav(page, "teams");
  assert(focused, "the section list moves focus to the page's heading", focused);
  await co.createTeam(page, "Mechanical");
  await co.addTeamMember(page, "Bob Builder");
  const teamMembers = await page.locator(".ad-team-member-row").count();
  assert(teamMembers === 1, "a member is added to the team", teamMembers);
  await shot(page, "c10-team-detail");
  assert(await co.removeTeamMember(page, "Bob Builder"), "a member is removed from the team", "still there");

  step("Team: the audit log's filters narrow it");
  await co.teamNav(page, "audit");
  const allEvents = await co.auditRows(page);
  const teamEvents = await co.auditFilter(page, "Event", "Created a team · Organisation");
  assert(teamEvents >= 1 && teamEvents < allEvents, "filtering by event narrows the audit log", { allEvents, teamEvents });

  step("9: remove a member, revoke an invitation");
  await co.teamPage(page, url, "members");
  await page.getByRole("button", { name: "More actions for Bob Builder" }).click();
  await page.getByRole("menuitem", { name: "Remove from organisation" }).click();
  await page.getByRole("dialog", { name: /Remove Bob Builder/ }).getByRole("button", { name: "Remove member" }).click();
  const removed = await bobRow
    .waitFor({ state: "detached", timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  assert(removed, "a member is removed", removed);
  await page.locator(".ad-invite-row").first().getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("dialog", { name: /Revoke the invitation/ }).getByRole("button", { name: "Revoke invitation" }).click();
  const revoked = await page
    .locator(".ad-invite-row")
    .first()
    .waitFor({ state: "detached", timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  assert(revoked, "an invitation is revoked", revoked);

  step("9: an SSO error on the Issuer URL field");
  await co.teamNav(page, "security");
  // An address without https:// is refused on the field itself; an issuer the server cannot reach
  // shows its error there too, but logs a 502 the console watch would count.
  await page.getByLabel("Issuer URL").fill("acme.okta.com");
  await page.getByLabel("Client ID").fill("graphicad");
  await page.getByLabel("Client secret").fill("not-a-secret");
  await page.getByRole("button", { name: "Turn on single sign-on" }).click();
  const issuer = page.getByLabel("Issuer URL");
  const invalid = await waitUntil(async () => (await issuer.getAttribute("aria-invalid")) === "true", { timeout: 30000, message: "the issuer error" })
    .then(() => true)
    .catch(() => false);
  const err = await issuer.evaluate((el) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim());
  assert(invalid && err.length > 0, "an SSO error shows on the Issuer URL field", err);
  await shot(page, "c11-sso-error");
  void bob;
  return { menus, memberMenu, audit: { allEvents, teamEvents }, ssoError: err };
}

// ---------------------------------------------------------------- Round 3

/** Overlay, Side by side (synced cameras), Before and After; a change lights up on hover (8). */
async function diffModes() {
  step("8: the 3D diff's modes, its change list and synced cameras");
  const dialog = co.diffDialog(page);
  const canvases = () => dialog.locator(".co-diff-pane canvas").count();
  const out = { overlay: await canvases() };
  await page.locator(".co-diff-change").first().hover();
  out.hot = await page.locator(".co-diff-change.is-hot").count();
  assert(out.hot === 1, "pointing at a change marks it (and lights up its geometry)", out.hot);
  await co.diffMode(page, "Side by side");
  await waitUntil(async () => (await canvases()) === 2, { timeout: 15000, message: "two views side by side" }).catch(() => {});
  out.side = await canvases();
  assert(out.side === 2, "Side by side shows two views", out.side);
  // Zooming the left view zooms the right one too.
  const panes = dialog.locator(".co-diff-pane");
  await page.waitForTimeout(800);
  const right = await panes.nth(1).screenshot();
  const box = await panes.nth(0).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
  await page.waitForTimeout(900);
  const rightAfter = await panes.nth(1).screenshot();
  out.synced = !right.equals(rightAfter);
  assert(out.synced, "the two cameras move together", out.synced);
  for (const m of ["Before", "After"]) {
    await co.diffMode(page, m);
    await waitUntil(async () => (await canvases()) === 1, { timeout: 15000, message: `${m} view` }).catch(() => {});
    out[m.toLowerCase()] = await canvases();
    assert(out[m.toLowerCase()] === 1, `${m} shows one view`, out[m.toLowerCase()]);
  }
  await co.diffMode(page, "Overlay");
  const trapped = await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
  assert(trapped, "focus stays inside the 3D diff", trapped);
  return out;
}

async function roundThree({ docId }) {
  // The Team checks left the page on Team settings.
  step("versions: branch rows show the last editor, and a version opens read-only");
  await co.setFeatureParam(page, docId, "main", "Extrude 1", "depth", "31 mm");
  await shell.openDocument(page, url, docId, "main");
  await page.reload();
  await shell.waitLive(page);
  await openPanel("Versions & history");
  const mainRow = page.locator(".co-branch-row").first();
  await waitUntil(async () => /Ada Lovelace/.test(await mainRow.innerText()), { timeout: 10000, message: "the last editor on main" }).catch(() => {});
  const branchText = await mainRow.innerText();
  assert(/Ada Lovelace/.test(branchText), "a branch row names its last editor", branchText);
  const more = page.getByRole("button", { name: "Actions for main" });
  await more.click();
  const items = await page.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  assert(items.some((t) => /Protect/.test(t)), "the branch's … menu offers Protect", items);
  await page.locator(".co-version-row").first().click();
  const view = page.getByRole("dialog", { name: /read-only/ });
  await view.waitFor();
  const banner = await view.locator(".co-version-banner").innerText();
  assert(/Restore on main/.test(banner) && /Branch from here/.test(banner), "a version opens read-only with Restore and Branch from here", banner);
  await view.locator(".co-diff-pane canvas, .co-diff-views .ui-empty").first().waitFor({ timeout: 30000 });
  await shot(page, "c12-version-view");
  await view.getByRole("button", { name: /Restore on main/ }).click();
  await view.waitFor({ state: "hidden" });
  await page.getByText(/^Restored V1/).first().waitFor({ timeout: 10000 });
  const restored = await waitUntil(
    async () => {
      const d = await co.branchDoc(page, docId, "main");
      const ps1 = Object.values(d.tabs).find((t) => t.kind.type === "part_studio");
      const f = Object.values(ps1.kind.features).find((x) => x.name === "Extrude 1");
      return f?.params?.depth?.v === "12 mm" ? f.params.depth.v : null;
    },
    { timeout: 10000, message: "main back at V1's 12 mm" },
  ).catch(() => "not restored");
  assert(restored === "12 mm", "Restore puts main back at V1", restored);

  step("releases: a candidate table, a confirmation of what becomes immutable, revisions by part");
  await openPanel("Releases");
  const summary = await co.newRelease(page, { item: "Component 1", partNumber: "GC-2001", version: "new" });
  assert(/never change/.test(summary) && /GC-2001/.test(summary), "the confirmation says what becomes immutable", summary);
  const card = await co.releaseText(page);
  const made = card.match(/Rev ([A-Z]+)/)?.[1] ?? "";
  assert(made && /GC-2001/.test(card) && summary.includes(made), "the release is made at the revision the confirmation named", { card, summary });
  // A second release of the same item: its part number comes from the last revision, and the next letter follows.
  await page.getByRole("button", { name: "New release", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New release" });
  const row = dialog.locator(".release-pick", { hasText: "Component 1" }).first();
  await row.waitFor({ timeout: 15000 });
  const prefilled = await row.getByPlaceholder("Part number").inputValue();
  const nextRev = await row.getByLabel(/^Revision for/).getAttribute("placeholder");
  const expected = String.fromCharCode(made.charCodeAt(made.length - 1) + 1);
  assert(prefilled === "GC-2001" && nextRev === expected, `the part number comes from the last revision and the next revision is ${expected}`, { prefilled, nextRev, made });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("radio", { name: "By part" }).click();
  const part = await page.locator(".co-part-card").first().innerText();
  assert(part.includes(`Rev ${made}`) && /Current/.test(part), "By part lists the item's revisions with the current one", part);
  await page.getByRole("radio", { name: "Releases" }).click();
  await shot(page, "c13-releases");
  return { branchText, versionBanner: banner, restored, release: card };
}

// ---------------------------------------------------------------- local mode

async function localRun() {
  step("a local document with changes");
  await shell.freshLocal(page, url);
  await shell.newFromSample(page);
  await page.locator(".tab, .sh-doc-element").first().waitFor();
  await shell.addTab(page, "Component");
  await page.locator(".tab", { hasText: "Component 2" }).first().waitFor();

  step("1: Versions & history docks, takes focus and closes on Esc");
  const docking = [await dockCheck("Versions & history")];

  step("3: the history survives a reload");
  await page.reload();
  await page.locator(".tab, .sh-doc-element").first().waitFor();
  await openPanel("Versions & history");
  const rows = await co.historyRows(page, { atLeast: 1 });
  const text = await page.locator("[data-dock-panel]").innerText();
  assert(rows >= 1, "history rows ≥ 1 after a reload", rows);
  assert(/Added tab Component 2/.test(text) && /\bYou\b/.test(text), "a change reads with its author", text);
  assert(!UUID.test(text), "no UUID in the panel", text.match(UUID)?.[0]);
  await shot(page, "l1-history");

  step("UX-B: a local history entry has a context menu");
  const menus = {};
  await menuCheck(menus, "local history entry", page.locator(".co-history-row").first());
  return { docking, rows, menus };
}

// ---------------------------------------------------------------- checks

/** Opens a panel from the rail if it is not open, and waits for it to load; returns the rail button. */
async function openPanel(label) {
  const rail = page.getByRole("button", { name: label, exact: true });
  if ((await rail.getAttribute("aria-expanded")) !== "true") await rail.click();
  await page.getByRole("region", { name: label, exact: true }).waitFor();
  await page.locator('[data-dock-panel] .co-panel:not([aria-busy="true"])').first().waitFor({ timeout: 15000 }).catch(() => {});
  return rail;
}

/** Acceptance 1 for one panel. */
async function dockCheck(label) {
  const rail = page.getByRole("button", { name: label, exact: true });
  const collapsed = await rail.getAttribute("aria-expanded");
  await rail.click();
  const region = page.getByRole("region", { name: label, exact: true });
  await region.waitFor();
  await page.waitForTimeout(250);
  const expanded = await rail.getAttribute("aria-expanded");
  const dock = await region.boundingBox();
  const canvas = await vp.canvas(page).boundingBox();
  const layout = await page.evaluate(() => {
    const body = document.querySelector("[data-dock-panel] .ui-dock-panel-body");
    const root = body?.firstElementChild;
    const panel = document.querySelector("[data-dock-panel]");
    return {
      position: root ? getComputedStyle(root).position : null,
      ownCloseButtons: panel ? [...panel.querySelectorAll(".ui-dock-panel-body button")].filter((b) => /^(Close|×)$/.test((b.getAttribute("aria-label") ?? b.textContent ?? "").trim())).length : -1,
      focusInside: !!document.activeElement?.closest("[data-dock-panel]"),
    };
  });
  await page.keyboard.press("Escape");
  await region.waitFor({ state: "hidden" });
  const back = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null);
  const after = await rail.getAttribute("aria-expanded");
  const r = { label, collapsed, expanded, after, dock, canvas, ...layout, back };
  assert(collapsed === "false" && expanded === "true" && after === "false", `${label}: the rail button's aria-expanded follows the panel`, r);
  assert(dock && canvas && canvas.x + canvas.width <= dock.x + 1, `${label}: docked beside the canvas, not over it`, { dock, canvas });
  assert(layout.position !== "absolute" && layout.position !== "fixed", `${label}: no absolute positioning`, layout.position);
  assert(layout.ownCloseButtons === 0, `${label}: no close button of its own (the dock has one)`, layout.ownCloseButtons);
  assert(layout.focusInside, `${label}: focus moves into the panel`, layout.focusInside);
  assert(back === label, `${label}: Esc closes it and focus returns to its rail button`, back);
  return r;
}

/** Acceptance 3: rows with people's names and no ids; returns the row texts. */
async function historyCheck(when) {
  await openPanel("Versions & history");
  const rows = await co.historyRows(page, { atLeast: 3, timeout: 10000 });
  const text = await page.locator(".history-drawer").first().innerText();
  assert(rows >= 3, `history rows ≥ 3 ${when}`, rows);
  assert(/Ada Lovelace/.test(text) && /Bob Builder/.test(text), `history names Ada and Bob ${when}`, text.slice(0, 400));
  assert(!UUID.test(text), `no UUID in the history ${when}`, text.match(UUID)?.[0]);
  return page.locator(".history-drawer .list-row").allInnerTexts();
}

/** Acceptance 10: no native dialog in the collaboration code, and none opened from it in this run. */
function nativeDialogs() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  let found = [];
  try {
    const out = execFileSync(process.execPath, ["tools/check-ui.mjs", "--only", "native-dialog", "--json"], { cwd: root, encoding: "utf8" });
    found = (JSON.parse(out).findings ?? []).filter((f) => f.file.includes("/src/collab/")).map((f) => `${f.file}:${f.line} ${f.detail}`);
  } catch (e) {
    found = [`check-ui failed: ${String(e?.message ?? e).slice(0, 200)}`];
  }
  assert(found.length === 0, "no prompt(), confirm() or alert() under collab/**", found);
  // Today's "New document" (S4) still asks for a name; nothing else may.
  const opened = watch(page).dialogs.filter((d) => !/Document name/.test(d));
  assert(opened.length === 0, "no native dialog opened during the run", opened);
}
