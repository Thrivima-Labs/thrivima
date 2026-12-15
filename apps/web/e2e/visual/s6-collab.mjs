// S6 visual script (plan section 4.10): the collaboration panels in the
// right dock, in both themes.
//
//   node e2e/visual/s6-collab.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768|all]
//
// Server mode builds a small history first: Ada makes a plate and saves V1,
// Bob (an editor) changes it, Ada branches "deeper" and sets the depth to
// 15 mm on main and 30 mm on the branch (the CO-2 conflict), comments
// mention Bob, V1 is released as revision A and a review asks to merge the
// branch; a second branch "wider" changes the plate sketch's width on both
// sides (the sketch-dimension conflict). Then it captures, per theme and size:
//   01-versions, 01-reviews, 01-releases, 01-comments  each dock panel
//   02-review, 02-review-merge-box, 02-review-3d        a review: conversation, merge checks, 3D tab
//   03-conflict, 03-conflict-resolved                  the review's conflict before and after a choice
//   03-sketch-conflict                                 a sketch dimension conflict with its values
//   04-mention, 04-pins                                @ autocomplete; a thread anchored to a face, with its pin
//   05-share                                           Share with a role menu open
//   06-notifications                                   Bob's notification list
//   07-menu-*                                          context menus: thread, change, version, branch, review, release
//   07-3d-diff-overlay, -hover, -side                  the 3D diff: overlay, a change lit up, side by side
//   01-version-view                                    a version opened read-only
//   08-release-new, -confirm, 08-releases-by-part      a new release's table and confirmation; revisions by part
//   09-team, 09-team-menu, 09-team-teams,              Team settings: Members, a member's "…" menu, Teams,
//   09-team-detail, 09-team-audit, 09-team-sso-error   a team's page, the audit log filtered by person, SSO error
// Local mode (no gc-server behind the URL) captures 01-history-local, the
// local document's history.
import { assert, step } from "../lib/common.mjs";
import * as co from "../lib/collab.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as shell from "../lib/shell.mjs";
import * as sk from "../lib/sketch.mjs";
import * as vp from "../lib/viewport.mjs";
import { capture, finishVisual, launchVisual, setSize, setTheme, visualArgs } from "./common.mjs";
import { api, newPage } from "../lib/common.mjs";

const { url, themes, sizes } = visualArgs({ stream: "s6-collab" });
// Bob's page, kept open for his notification list.
let bobPage2 = null;
const { browser, page } = await launchVisual({ size: sizes[0], label: "Ada" });
const server = await shell.serverMode(url);
const result = server ? await serverShots() : await localShots();
await finishVisual(browser, result);

// ---------------------------------------------------------------- server mode

async function serverShots() {
  step("Ada makes a plate");
  await shell.register(page, url, { name: "Ada Lovelace", prefix: "ada" });
  const docId = await shell.newDocument(page);
  await shell.waitLive(page);
  await plate();
  const ada = await co.currentUser(page);
  const v1 = await co.saveVersion(page, docId, "V1", "main", "First plate for the bracket");

  step("Bob edits it");
  const bobPage = await newPage(browser, { viewport: sizes[0], label: "Bob" });
  await shell.register(bobPage, url, { name: "Bob Builder", prefix: "bob" });
  const bob = await co.currentUser(bobPage);
  await co.shareWith(page, docId, bob.email, "editor");
  await co.setFeatureParam(bobPage, docId, "main", "Extrude 1", "depth", "12 mm");

  step("the CO-2 conflict: main at 15 mm, deeper at 30 mm");
  await co.createBranch(page, docId, "deeper");
  await co.setFeatureParam(page, docId, "main", "Extrude 1", "depth", "15 mm");
  await co.setFeatureParam(page, docId, "deeper", "Extrude 1", "depth", "30 mm");

  step("comments, a release and a review");
  const thread = await co.postComment(page, docId, `@[${bob.name}](user:${bob.id}) can you check the plate depth before we release it?`);
  await co.postComment(bobPage, docId, "Looks right to me. 30 mm would be stiffer, though.", { parentId: thread.id });
  await co.postComment(bobPage, docId, "The corner holes need a chamfer for the screw heads.");
  bobPage2 = bobPage;
  await co.createRelease(page, docId, { versionId: v1.id, title: "Initial release", partNumber: "GC-1001" });
  await co.createReview(page, docId, {
    title: "Deeper plate",
    description: "Doubles the depth so the bracket takes the motor's torque.",
    source: "deeper",
    reviewers: [bob.id],
  });

  step("a sketch dimension conflict on wider");
  const width = await co.addSketchDimension(page, docId, "main", "Sketch 1");
  await co.createBranch(page, docId, "wider");
  await co.setSketchDimension(page, docId, "main", "Sketch 1", width, width + 5);
  await co.setSketchDimension(page, docId, "wider", "Sketch 1", width, width + 10);
  const wider = await co.createReview(page, docId, { title: "Wider plate", description: "Ten millimetres wider for the second bolt row.", source: "wider", reviewers: [bob.id] });
  await api(bobPage, "POST", `/documents/${docId}/reviews/${wider.id}/approve`, { comment: "Looks good. The **second bolt row** clears the motor flange." });
  await co.postComment(page, docId, "Thanks! I'll merge once main settles.", { anchor: { review_id: wider.id } });

  step("Ada opens the branch");
  await shell.openDocument(page, url, docId, "deeper");
  await shell.waitLive(page);
  await ps.bodies(page, { atLeast: 1 });

  for (const theme of themes) {
    // The parts list folds into the left rail below 1280 px: check it at the first size.
    await setSize(page, sizes[0]);
    await setTheme(page, theme);
    await shell.waitLive(page);
    await ps.bodies(page, { atLeast: 1 });
    for (const size of sizes) {
      await setSize(page, size);
      step(`${theme} ${size.width}x${size.height}: dock panels`);
      for (const [panel, name] of [["Versions", "versions"], ["Reviews", "reviews"], ["Releases", "releases"], ["Comments", "comments"]]) {
        await co.openPanel(page, panel);
        await settle();
        await capture(page, 1, name);
      }
      step(`${theme} ${size.width}x${size.height}: conflict resolution`);
      await co.openPanel(page, "Reviews");
      await co.openReview(page, "Deeper plate");
      const texts = await co.conflictTexts(page);
      assert(texts.length === 1, "one conflict", texts);
      assert(!(await co.mergeEnabled(page)), "merge waits for the conflict", true);
      await co.reviewTab(page, "Changes");
      await settle();
      await capture(page, 3, "conflict");
      await co.resolveConflict(page, 0, "deeper");
      await settle();
      // Bob's review is still pending, so the honest path is Merge anyway.
      await co.reviewTab(page, "Conversation");
      const anyway = page.getByRole("button", { name: "Merge anyway" });
      assert((await anyway.getAttribute("aria-disabled")) !== "true", "Merge anyway is offered once the conflict is resolved", false);
      // Short windows scroll the dock: show the merge box with the conflict.
      await page.locator(".co-merge-box, .merge-box").first().scrollIntoViewIfNeeded();
      await settle();
      await capture(page, 3, "conflict-resolved");
      // The panel remembers the open review; leave it on the list for the next size's 01-reviews.
      await backToList();
      await co.openReview(page, "Wider plate");
      await page.locator(".co-tl-verdict").first().waitFor({ timeout: 10000 });
      await settle();
      await capture(page, 2, "review");
      await page.locator(".co-merge-checks").first().scrollIntoViewIfNeeded();
      await settle();
      await capture(page, 2, "review-merge-box");
      await co.conflictTexts(page);
      await page.locator(".co-conflict", { hasText: "Sketch 1" }).first().scrollIntoViewIfNeeded();
      await settle();
      await capture(page, 3, "sketch-conflict");
      await co.reviewTab(page, "3D");
      await page.locator(".co-diff-inline .legend").first().waitFor();
      await waitLegend(page.locator(".co-diff-inline .legend").first());
      await settle(1200);
      await capture(page, 2, "review-3d");

      step(`${theme} ${size.width}x${size.height}: 3D diff`);
      await co.open3dDiff(page);
      await settle(1200);
      await capture(page, 7, "3d-diff-overlay");
      await page.locator(".co-diff-change").first().hover();
      await page.waitForTimeout(600);
      await capture(page, 7, "3d-diff-hover");
      await co.diffMode(page, "Side by side");
      await page.waitForTimeout(1500);
      await capture(page, 7, "3d-diff-side");
      await page.keyboard.press("Escape");
      await co.diffDialog(page).waitFor({ state: "hidden" });
      await backToList();
      await closeDock();

      step(`${theme} ${size.width}x${size.height}: a version, read-only`);
      await co.openPanel(page, "Versions & history");
      await page.locator(".co-version-row").first().click();
      const versionView = page.getByRole("dialog", { name: /read-only/ });
      await versionView.waitFor();
      await versionView.locator(".co-diff-pane canvas, .co-diff-views .ui-empty").first().waitFor({ timeout: 30000 });
      await settle(1500);
      await capture(page, 1, "version-view");
      await page.keyboard.press("Escape");
      await versionView.waitFor({ state: "hidden" });

      step(`${theme} ${size.width}x${size.height}: a new release`);
      await co.openPanel(page, "Releases");
      await page.getByRole("button", { name: "New release", exact: true }).first().click();
      const rel = page.getByRole("dialog", { name: "New release" });
      await rel.locator(".release-pick").first().waitFor({ timeout: 15000 });
      await rel.getByRole("combobox").first().click();
      await page.getByRole("option").nth(1).click();
      await rel.locator(".release-pick").first().locator("input[type=checkbox]").check();
      await rel.getByRole("button", { name: /Release parts of/ }).first().click();
      await rel.locator(".release-pick.is-part").first().waitFor({ timeout: 30000 }).catch(() => {});
      await settle();
      await capture(page, 8, "release-new");
      await rel.getByRole("button", { name: "Review release" }).click();
      const confirm = page.getByRole("dialog", { name: "Confirm the release" });
      await confirm.waitFor();
      await settle();
      await capture(page, 8, "release-confirm");
      await page.keyboard.press("Escape");
      await confirm.waitFor({ state: "hidden" });
      await page.getByRole("radio", { name: "By part" }).click();
      await page.locator(".co-part-card").first().waitFor();
      await settle();
      await capture(page, 8, "releases-by-part");
      await page.getByRole("radio", { name: "Releases" }).click();
      await closeDock();

      step(`${theme} ${size.width}x${size.height}: mentions and pins`);
      await co.openPanel(page, "Comments");
      await vp.clickAt(page, 0, -10);
      const field = page.getByLabel("New comment");
      await field.click();
      await field.fill("");
      await field.pressSequentially("Does the edge need more margin, @Bo");
      await page.locator(".co-mention-list [role=option]").first().waitFor({ timeout: 5000 }).catch(() => {});
      await settle(300);
      await capture(page, 4, "mention");
      await field.press("Enter");
      await field.pressSequentially("?");
      await field.press("Control+Enter");
      await page.locator(".co-thread", { hasText: "need more margin" }).last().waitFor();
      await page.locator(".co-pin").last().waitFor({ timeout: 5000 }).catch(() => {});
      await settle();
      await capture(page, 4, "pins");

      step(`${theme} ${size.width}x${size.height}: context menus`);
      await menuShot(page.locator(".co-thread").last(), "menu-thread");
      await co.openPanel(page, "Versions & history");
      await page.locator(".co-history-row").nth(1).waitFor();
      await menuShot(page.locator(".co-history-row").nth(1), "menu-change");
      await menuShot(page.locator(".co-version-row").first(), "menu-version");
      await menuShot(page.locator(".co-branch-row").nth(1), "menu-branch");
      await co.openPanel(page, "Reviews");
      await backToList();
      await menuShot(page.locator("[data-review]").first(), "menu-review");
      await co.openPanel(page, "Releases");
      await menuShot(page.locator("[data-release]").first(), "menu-release");
      await closeDock();

      step(`${theme} ${size.width}x${size.height}: share`);
      await page.getByRole("button", { name: "Share", exact: true }).first().click();
      const share = page.locator(".co-share");
      await share.waitFor();
      await share.getByRole("button", { name: /^Role of Bob Builder/ }).click();
      await page.locator("[role=menu]").first().waitFor();
      await settle(300);
      await capture(page, 5, "share");
      await page.keyboard.press("Escape");
      await page.locator("[role=menu]").first().waitFor({ state: "detached" }).catch(() => {});
      await page.keyboard.press("Escape");
      await share.waitFor({ state: "detached" });

      step(`${theme} ${size.width}x${size.height}: notifications`);
      await bobPage2.setViewportSize(size);
      await bobPage2.reload();
      await setTheme(bobPage2, theme);
      await co.notifications(bobPage2);
      await bobPage2.mouse.move(2, 2);
      await bobPage2.waitForTimeout(500);
      await capture(bobPage2, 6, "notifications");
      await bobPage2.keyboard.press("Escape");

      step(`${theme} ${size.width}x${size.height}: presence and follow mode`);
      await shell.openDocument(bobPage2, url, docId, "deeper");
      await shell.waitLive(bobPage2);
      const avatar = page.locator(".presence button.ui-avatar, .presence .avatar").first();
      await avatar.waitFor({ timeout: 15000 });
      await avatar.hover();
      await page.getByRole("tooltip").first().waitFor({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(400);
      await capture(page, 10, "presence");
      await avatar.click();
      await page.locator(".presence .is-following, .presence .following").first().waitFor({ timeout: 5000 }).catch(() => {});
      await page.mouse.move(2, 2);
      await page.waitForTimeout(600);
      await capture(page, 10, "following");
      await avatar.click();
    }
  }

  step("Team settings");
  // Bob joins Ada's organisation and a team, and one invitation waits, so every Team page has content.
  const me = await api(page, "GET", "/auth/me");
  const orgId = me.orgs[0].id;
  await api(page, "POST", `/orgs/${orgId}/invites`, { email: bob.email, role: "member" });
  await api(page, "POST", `/orgs/${orgId}/invites`, { email: `grace${Date.now()}@example.com`, role: "guest" });
  const eng = await api(page, "POST", `/orgs/${orgId}/teams`, { name: "Engineering" });
  const mech = await api(page, "POST", `/orgs/${orgId}/teams`, { name: "Mechanical", parent_team_id: eng.id });
  await api(page, "POST", `/teams/${mech.id}/members`, { user_id: bob.id });
  await api(page, "POST", `/teams/${mech.id}/members`, { user_id: ada.id });
  for (const theme of themes) {
    await setTheme(page, theme);
    for (const size of sizes) {
      await setSize(page, size);
      step(`${theme} ${size.width}x${size.height}: Team`);
      await co.teamPage(page, url, "members");
      await page.locator(".ad-invite-row").first().waitFor({ timeout: 10000 });
      await settle();
      await capture(page, 9, "team");
      await menuShot(page.locator(".ad-member-row", { hasText: bob.name }), "team-menu", 9);
      await co.teamPage(page, url, "teams");
      await page.locator(".ad-team-row").first().waitFor();
      await settle();
      await capture(page, 9, "team-teams");
      await page.locator(".ad-team-row", { hasText: "Mechanical" }).click();
      await page.locator(".ad-team-member-row").first().waitFor({ timeout: 10000 });
      await settle();
      await capture(page, 9, "team-detail");
      await co.teamPage(page, url, "audit");
      await co.auditRows(page);
      await co.auditFilter(page, "Person", ada.name);
      await settle();
      await capture(page, 9, "team-audit");
      await co.teamPage(page, url, "security");
      await page.getByLabel("Issuer URL").fill("acme.okta.com");
      await page.getByRole("button", { name: "Turn on single sign-on" }).click();
      await settle();
      await capture(page, 9, "team-sso-error");
    }
  }
  return { docId, users: [ada.name, bob.name] };
}

/** Waits until a 3D diff legend shows its volumes. */
async function waitLegend(legend) {
  for (let i = 0; i < 60; i++) {
    if (/cm³|mm³|No change/.test(await legend.innerText().catch(() => ""))) return;
    await page.waitForTimeout(500);
  }
}

/** Back from a review to the list of reviews, if a review is open. */
async function backToList() {
  const back = page.getByRole("button", { name: "All reviews", exact: true });
  if (await back.count()) {
    await back.click();
    await page.locator("[data-review]").first().waitFor();
  }
}

/** A context menu on `target`, captured, then closed. */
async function menuShot(target, name, nn = 7) {
  await co.contextMenu(page, target);
  await settle(200);
  await capture(page, nn, name);
  await co.closeMenu(page, target);
}

/** A 300 x 200 px rectangle on Top, extruded. */
async function plate() {
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
}

// ---------------------------------------------------------------- local mode

async function localShots() {
  step("a local document with a few changes");
  await shell.freshLocal(page, url);
  await shell.newFromSample(page);
  await page.locator(".tab").first().waitFor();
  // The sample opens on its OpenSCAD tab; hiding and showing objects are not
  // edits, so make edits the history records: a Component and a sketch.
  await shell.addTab(page, "Component");
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-120, -80], [120, 80]);
  await sk.finish(page);
  for (const theme of themes) {
    await setTheme(page, theme);
    for (const size of sizes) {
      await setSize(page, size);
      step(`${theme} ${size.width}x${size.height}: history`);
      await co.openPanel(page, "History");
      await settle();
      await capture(page, 1, "history-local");
      await closeDock();
    }
  }
  return {};
}

// ---------------------------------------------------------------- helpers

/** Lets lists load and tooltips or focus rings from the last click settle. */
async function settle(ms = 700) {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(ms);
}

/** Closes the open dock panel (Esc inside it), if one is open. */
async function closeDock() {
  const open = page.locator("[data-dock-panel]");
  if (!(await open.count())) return;
  await open.first().locator("h2").first().focus();
  await page.keyboard.press("Escape");
  await open.first().waitFor({ state: "detached" }).catch(() => {});
  await setSize(page, page.viewportSize());
}
