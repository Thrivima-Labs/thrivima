// Collaboration and admin helpers (contract C10, owner S6): document panels,
// history, reviews and diffs, notifications, follow mode, releases, Team.
// The API helpers prepare server state that the UI flows then work on.
import { api, waitUntil } from "./common.mjs";

// The dock rail's button (C5) for each panel.
const PANELS = {
  history: "Versions & history",
  versions: "Versions & history",
  reviews: "Reviews",
  releases: "Releases",
  comments: "Comments",
};

/** Opens a document panel: "History", "Versions", "Reviews", "Releases", "Comments"; waits until it shows. */
export async function openPanel(page, name) {
  const rail = PANELS[name.toLowerCase()] ?? name;
  const button = page.getByRole("button", { name: rail, exact: true }).first();
  // A rail button toggles the dock: clicking an open panel's button would close it.
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  // The dock is a region named after the open panel.
  await page.getByRole("region", { name: rail, exact: true }).waitFor();
  // Panels load on first open: wait for the panel itself, not its placeholder.
  await page.locator('[data-dock-panel] .co-panel:not([aria-busy="true"])').first().waitFor({ timeout: 15000 }).catch(() => {});
}

/** Change rows in the open history panel; with `atLeast`, waits up to `timeout` for them. */
export async function historyRows(page, { atLeast = 0, timeout = 5000 } = {}) {
  // The first drawer: in server mode Versions & history stacks the branch and version lists below it.
  const rows = page.locator(".history-drawer").first().locator(".list-row");
  if (atLeast > 0) await waitUntil(async () => (await rows.count()) >= atLeast, { timeout, message: `${atLeast} history row(s)` }).catch(() => {});
  return rows.count();
}

/** Requests a review of the current branch from the open Reviews panel; waits for the review to open. */
export async function requestReview(page, title) {
  // The dock header's button; an empty list repeats it.
  await page.getByRole("button", { name: "Request review", exact: true }).first().click();
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create review" }).click();
  // The review opens on its conversation; the merge box appears once the branches are compared.
  await page.locator(".co-merge-checks .co-check").first().waitFor({ timeout: 15000 });
}

/** Shows a tab of the open review: "Conversation", "Changes" or "3D". */
export async function reviewTab(page, name) {
  const tab = page.locator(".co-review-tabs").getByRole("tab", { name: new RegExp(`^${name}`) }).first();
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await waitUntil(async () => (await tab.getAttribute("aria-selected")) === "true", { timeout: 3000, message: `the ${name} tab` });
}

/** Rows of the review's readable diff (its Changes tab). */
export async function diffRows(page) {
  if (await page.locator(".co-review-tabs").count()) await reviewTab(page, "Changes");
  // The branches are compared on the server: wait for the rows, or for the panel to say there are none.
  // A preview re-run after a conflict choice answers a moment later than the panel's text, so rows win.
  await page.locator(".diff-list li").first().waitFor({ timeout: 10000 }).catch(() => {});
  return page.locator(".diff-list li").allInnerTexts();
}

/** The open 3D diff dialog. */
export const diffDialog = (page) => page.getByRole("dialog", { name: /^3D changes/ });

/** Opens the 3D diff from the review's Changes tab (or a comparison) and waits until both states are regenerated and measured. */
export async function open3dDiff(page) {
  if (await page.locator(".co-review-tabs").count()) await reviewTab(page, "Changes");
  await page.getByRole("button", { name: "View 3D changes" }).first().click();
  const legend = diffDialog(page).locator(".legend").first();
  await legend.waitFor();
  // Zero entries are left out; with no volume change at all the legend says so.
  await waitUntil(async () => /cm³|mm³|No change/.test(await legend.innerText()), { timeout: 30000, message: "the 3D diff volumes" });
  await page.waitForTimeout(800);
}

/** The 3D diff legend ("added 31.46 cm³ unchanged"). */
export async function diffLegend(page) {
  return diffDialog(page).locator(".legend").first().innerText();
}

/** Picks a 3D diff mode: "Overlay", "Side by side", "Before" or "After". */
export async function diffMode(page, name) {
  await diffDialog(page).getByRole("radio", { name, exact: true }).click();
}

/** Closes the 3D diff. */
export async function closeDiff(page) {
  await diffDialog(page).getByRole("button", { name: "Close" }).first().click();
  await diffDialog(page).waitFor({ state: "hidden" });
}

/** Merges the open review; waits for the app to switch to the target branch. */
export async function merge(page, target = "main") {
  if (await page.locator(".co-review-tabs").count()) await reviewTab(page, "Conversation");
  await page.getByRole("button", { name: new RegExp(`Merge into ${target}`) }).first().click();
  await waitUntil(() => new RegExp(`#/d/[^/]+/${target}(/|$)`).test(page.url()), { timeout: 15000, message: `the ${target} branch to open` });
}

/** Waits for the unread badge, opens the notification centre and returns its rows. */
export async function notifications(page) {
  // The bell is an S0 IconButton with its count badge now; `.notif-badge` before the redesign.
  const badge = page.locator(".notif .ui-iconbtn-badge, .notif-badge").first();
  // The bell polls every 20 s; a page loaded before the event needs a fresh load.
  if (!(await badge.isVisible().catch(() => false))) await page.reload();
  await badge.waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: /Notifications/ }).first().click();
  const first = page.locator(".notif-row").first();
  await first.waitFor();
  // Playwright's visibility check ignores clipping by an ancestor's overflow; what is drawn at the row's centre must be the row.
  const seen = await notificationVisibility(page);
  if (!seen.inside) throw new Error(`the notification list is covered or clipped: ${JSON.stringify(seen)}`);
  return page.locator(".notif-row").allInnerTexts();
}

/** Whether the first notification row is what is drawn at its own centre (not hidden under the header or clipped). */
export async function notificationVisibility(page) {
  return page.evaluate(() => {
    const row = document.querySelector(".notif-row");
    if (!row) return { inside: false, reason: "no row" };
    const r = row.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { inside: !!hit && row.contains(hit), rect: [r.left, r.top, r.width, r.height].map(Math.round), hit: hit?.className?.toString() ?? hit?.tagName ?? null };
  });
}

// Presence avatars: the stack's Avatar buttons (the "+N" chip is not a person).
const presenceAvatars = (page) => page.locator(".presence button.ui-avatar");

/** Clicks the first collaborator's avatar to follow them; returns how many avatars are shown. */
export async function followFirst(page) {
  const avatars = presenceAvatars(page);
  await avatars.first().waitFor({ timeout: 10000 });
  const n = await avatars.count();
  await avatars.first().click();
  return n;
}

/** Avatars in the following state; with `atLeast`, waits up to `timeout` for them. */
export async function followingCount(page, { atLeast = 0, timeout = 5000 } = {}) {
  const following = page.locator(".presence .ui-avatar.is-following");
  if (atLeast > 0) await waitUntil(async () => (await following.count()) >= atLeast, { timeout, message: "follow mode" }).catch(() => {});
  return following.count();
}

/**
 * Creates a release from the open Releases panel: one element, one part
 * number, from the newest saved version (or `version: "new"` for the current
 * state). Goes through the confirmation step; returns its text.
 */
export async function newRelease(page, { item = "Component", partNumber, version = "latest" }) {
  // The dock header's button; an empty list repeats it.
  await page.getByRole("button", { name: "New release", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New release" });
  await dialog.waitFor();
  const row = dialog.locator(".release-pick", { hasText: item }).first();
  await row.waitFor({ timeout: 15000 });
  if (version === "latest") {
    // The first saved version follows "Current state of …" in the list.
    await dialog.getByRole("combobox").first().click();
    await page.getByRole("option").nth(1).click();
  }
  await row.locator("input[type=checkbox]").check();
  if (partNumber) await row.getByPlaceholder("Part number").fill(partNumber);
  await dialog.getByRole("button", { name: "Review release" }).click();
  const confirm = page.getByRole("dialog", { name: "Confirm the release" });
  await confirm.waitFor();
  const summary = await confirm.innerText();
  await confirm.getByRole("button", { name: /Create (version and )?release|Send for approval/ }).click();
  await confirm.waitFor({ state: "hidden", timeout: 15000 });
  await page.locator(".release").first().waitFor();
  return summary;
}

/** Text of the newest release card. */
export async function releaseText(page) {
  return page.locator(".release").first().innerText();
}

/** Opens Team's Provisioning page and returns the SCIM base URL shown to org owners. */
export async function teamScimBase(page, url) {
  await teamPage(page, url, "provisioning");
  await page.getByRole("heading", { name: /User provisioning/ }).waitFor();
  return page.locator(".admin-card code").first().innerText();
}

// ---------------------------------------------------------------- API set-up

export async function saveVersion(page, docId, name, branch = "main", description = "") {
  return api(page, "POST", `/documents/${docId}/versions`, { name, branch, description });
}

export async function createBranch(page, docId, name, from = "main") {
  return api(page, "POST", `/documents/${docId}/branches`, { name, from: `branch:${from}` });
}

/** Sequence number of a branch head; it grows by one per accepted op. */
export async function branchHead(page, docId, branch) {
  const all = await api(page, "GET", `/documents/${docId}/branches`);
  return all.find((b) => b.name === branch)?.head_seq ?? 0;
}

/** Waits until the server has accepted ops up to `seq` on `branch`. */
export async function waitBranchHead(page, docId, branch, seq, { timeout = 15000 } = {}) {
  await waitUntil(async () => (await branchHead(page, docId, branch)) >= seq, { timeout, interval: 250, message: `${branch} to reach seq ${seq}` });
}

export async function shareWith(page, docId, email, role = "editor") {
  return api(page, "PUT", `/documents/${docId}/permissions`, { email, role });
}

export async function mergedReviewCount(page, docId) {
  return (await api(page, "GET", `/documents/${docId}/reviews?status=merged`)).length;
}

/** The signed-in user ({ id, name, email }). */
export async function currentUser(page) {
  return (await api(page, "GET", "/auth/me")).user;
}

/** The document on `branch` as the server holds it now. */
export async function branchDoc(page, docId, branch = "main") {
  return (await api(page, "GET", `/documents/${docId}/branches/${encodeURIComponent(branch)}`)).doc;
}

/** Applies one op to `branch` through the REST API, as the page's user; returns `{ seq, summary }`. */
export async function applyOp(page, docId, branch, op) {
  return api(page, "POST", `/documents/${docId}/branches/${encodeURIComponent(branch)}/ops`, { op });
}

/** Sets a Component feature's parameter by the feature's name: setFeatureParam(page, id, "main", "Extrude 1", "depth", "15 mm"). */
export async function setFeatureParam(page, docId, branch, featureName, key, expr) {
  const doc = await branchDoc(page, docId, branch);
  for (const tab of Object.values(doc.tabs)) {
    if (tab.kind.type !== "part_studio") continue;
    const f = Object.values(tab.kind.features).find((x) => x.name === featureName);
    if (f) return applyOp(page, docId, branch, { op: "set_param", tab: tab.id, feature: f.id, key, value: { t: "expr", v: expr } });
  }
  throw new Error(`no feature named "${featureName}" on ${branch}`);
}

/** Ids and names of the server's regenerated bodies of a Component on `branch`. */
export async function studioBodies(page, docId, branch, tabId) {
  const r = await api(page, "POST", `/documents/${docId}/branches/${encodeURIComponent(branch)}/regenerate`, { tab_id: tabId });
  return (r.bodies ?? []).map((b) => ({ id: b.id, name: b.name }));
}

/** Texts of the open Versions & history panel's change rows (newest first), with every group expanded. */
export async function historyTexts(page) {
  const drawer = page.locator(".history-drawer").first();
  const more = drawer.locator(".co-history-more button");
  while (await more.count()) await more.first().click();
  return drawer.locator(".co-history-summary").allInnerTexts();
}

/** Makes a branch from the branch chip's menu (F34) and waits until it is open. */
export async function newBranchFromHere(page, name) {
  await page.locator(".sh-branch").first().click();
  await page.getByRole("menuitem", { name: /^New branch from here/ }).click();
  await page.getByLabel("Branch name").fill(name);
  await page.getByRole("button", { name: "Create branch" }).click();
  await waitUntil(() => new RegExp(`#/d/[^/]+/${name}(/|$)`).test(page.url()), { timeout: 15000, message: `branch ${name} to open` });
}

/** Posts a comment (a reply with `parentId`); returns the comment. */
export async function postComment(page, docId, body, { parentId, anchor } = {}) {
  return (await api(page, "POST", `/documents/${docId}/comments`, { body, parent_id: parentId, anchor })).comment;
}

/** Opens a design review through the API; returns it. */
export async function createReview(page, docId, { title, description = "", source, target = "main", reviewers = [] }) {
  return api(page, "POST", `/documents/${docId}/reviews`, { title, description, source, target, reviewers });
}

/** Creates a release of the first Component at `versionId`; without approvers it is released at once. */
export async function createRelease(page, docId, { versionId, title, partNumber, approvers = [], notes = "" }) {
  const doc = await branchDoc(page, docId, "main");
  const tab = Object.values(doc.tabs).find((t) => t.kind.type === "part_studio");
  return api(page, "POST", `/documents/${docId}/releases`, {
    version_id: versionId, title, notes, approvers, items: [{ tab_id: tab.id, part_number: partNumber }],
  });
}

// ---------------------------------------------------------------- reviews: detail, conflicts, merge

/** Opens a review from the open Reviews panel's list by its title. */
export async function openReview(page, title) {
  await page.getByText(title, { exact: true }).first().click();
  await page.locator(".co-review-title").first().waitFor({ timeout: 20000 });
}

/** The conflicts shown in the open review (its Changes tab): one text per conflict. */
export async function conflictTexts(page) {
  if (await page.locator(".co-review-tabs").count()) await reviewTab(page, "Changes");
  const cards = page.locator(".co-conflict");
  await cards.first().waitFor({ timeout: 20000 });
  return cards.allInnerTexts();
}

/**
 * Resolves conflict `index` of the open review by the value it keeps: a branch
 * name ("main", "deeper") or "base" for the value both branches started from.
 */
export async function resolveConflict(page, index, keep) {
  if (await page.locator(".co-review-tabs").count()) await reviewTab(page, "Changes");
  const card = page.locator(".co-conflict").nth(index);
  const radio = keep === "base" ? card.locator("[data-choice=base]") : card.locator(`[data-branch="${keep}"]`);
  await radio.first().check();
}

/** Whether the open review's merge button can be pressed now. */
export async function mergeEnabled(page) {
  if (await page.locator(".co-review-tabs").count()) await reviewTab(page, "Conversation");
  const b = page.getByRole("button", { name: /Merge into/ }).first();
  return (await b.isEnabled()) && (await b.getAttribute("aria-disabled")) !== "true";
}

/** Sets a dimension of a sketch by its value: setSketchDimension(page, id, "main", "Sketch 1", 50, 55). */
export async function setSketchDimension(page, docId, branch, sketchName, from, to) {
  const doc = await branchDoc(page, docId, branch);
  for (const tab of Object.values(doc.tabs)) {
    if (tab.kind.type !== "part_studio") continue;
    const f = Object.values(tab.kind.features).find((x) => x.name === sketchName);
    if (!f) continue;
    const key = Object.keys(f.params).find((k) => f.params[k]?.t === "json" && Array.isArray(f.params[k].v?.constraints));
    if (!key) throw new Error(`${sketchName} has no sketch geometry`);
    const geometry = structuredClone(f.params[key]);
    const c = geometry.v.constraints.find((x) => typeof x.d === "number" && Math.abs(x.d - from) < 1e-6);
    if (!c) throw new Error(`no ${from} mm dimension in ${sketchName}`);
    c.d = to;
    return applyOp(page, docId, branch, { op: "set_param", tab: tab.id, feature: f.id, key, value: geometry });
  }
  throw new Error(`no sketch named "${sketchName}" on ${branch}`);
}

// ---------------------------------------------------------------- context menus (addendum UX-B)

/**
 * Opens the context menu of `target` (a locator) with a right-click, or with
 * Shift+F10 when `key` is set, and returns what it shows: its item names,
 * whether it lies inside the window, and the element that had focus.
 */
export async function contextMenu(page, target, { key = false, at } = {}) {
  if (key) {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  } else {
    const box = await target.boundingBox();
    const p = at ?? { x: Math.min(40, box.width / 2), y: Math.min(14, box.height / 2) };
    await target.click({ button: "right", position: p });
  }
  const menu = page.locator("[role=menu]").first();
  await menu.waitFor({ timeout: 5000 });
  // Let the entry animation finish before measuring.
  await page.waitForTimeout(250);
  const box = await menu.boundingBox();
  const vp = page.viewportSize();
  const items = await menu.locator("[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]").allInnerTexts();
  const inside = !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width + 0.5 && box.y + box.height <= vp.height + 0.5;
  return { items: items.map((t) => t.split("\n")[0].trim()), inside, box };
}

/** Closes the open menu with Esc; returns whether focus went back to `target` (or into it). */
export async function closeMenu(page, target) {
  await page.keyboard.press("Escape");
  await page.locator("[role=menu]").first().waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  return target.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
}

/** Runs one item of the open menu by its name. */
export async function chooseMenuItem(page, name) {
  await page.locator("[role=menu]").first().getByRole("menuitem", { name, exact: false }).first().click();
}

/**
 * Dimensions the first horizontal line of a sketch with its current length,
 * rounded to whole millimetres, as the sketcher would; returns that value.
 */
export async function addSketchDimension(page, docId, branch, sketchName) {
  const doc = await branchDoc(page, docId, branch);
  for (const tab of Object.values(doc.tabs)) {
    if (tab.kind.type !== "part_studio") continue;
    const f = Object.values(tab.kind.features).find((x) => x.name === sketchName);
    if (!f) continue;
    const key = Object.keys(f.params).find((k) => f.params[k]?.t === "json" && Array.isArray(f.params[k].v?.constraints));
    const geometry = structuredClone(f.params[key]);
    const s = geometry.v;
    const line = s.constraints.find((c) => c.type === "horizontal")?.line;
    const e = s.entities.find((x) => x.id === line);
    const p = (id) => s.points.find((q) => q.id === id);
    const value = Math.round(Math.hypot(p(e.p2).x - p(e.p1).x, p(e.p2).y - p(e.p1).y));
    s.constraints.push({ type: "length", line, d: value });
    await applyOp(page, docId, branch, { op: "set_param", tab: tab.id, feature: f.id, key, value: geometry });
    return value;
  }
  throw new Error(`no sketch named "${sketchName}" on ${branch}`);
}

// ---------------------------------------------------------------- Team settings

const TEAM_TITLES = { members: "Members", teams: "Teams", security: "Security & SSO", provisioning: "Provisioning", audit: "Audit log" };

/** Opens a Team settings page by its address (`#/team/<section>`) and waits for its heading. */
export async function teamPage(page, url, section = "members") {
  await page.goto(`${url}#/team${section === "members" ? "" : `/${section}`}`);
  await page.getByRole("heading", { level: 1, name: TEAM_TITLES[section], exact: true }).waitFor({ timeout: 15000 });
}

/** Opens a Team settings page from the section list on the left; returns whether the heading took focus. */
export async function teamNav(page, section) {
  await page.locator(`.ad-nav-link[data-section="${section}"]`).click();
  const heading = page.getByRole("heading", { level: 1, name: TEAM_TITLES[section], exact: true });
  await heading.waitFor({ timeout: 15000 });
  return heading.evaluate((h) => document.activeElement === h);
}

/** The items of a member's "…" menu, read and closed again. */
export async function memberMenuItems(page, name) {
  await page.getByRole("button", { name: `More actions for ${name}`, exact: true }).click();
  const menu = page.getByRole("menu").last();
  await menu.waitFor();
  const items = await menu.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  return items.map((t) => t.trim());
}

/** Creates a team from the Teams page's popover and opens its page. */
export async function createTeam(page, name) {
  await page.getByRole("button", { name: "New team", exact: true }).first().click();
  await page.getByLabel("Team name").fill(name);
  await page.getByLabel("Team name").press("Enter");
  const row = page.locator(".ad-team-row", { hasText: name });
  await row.waitFor({ timeout: 10000 });
  await row.click();
  await page.locator(".ad-back").waitFor();
}

/** On a team's page: adds an organisation member by name with the "Add a member" picker. */
export async function addTeamMember(page, name) {
  await page.getByRole("combobox", { name: "Add a member to the team" }).click();
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  await page.locator(".ad-team-member-row", { hasText: name }).waitFor({ timeout: 10000 });
}

/** On a team's page: removes a member; resolves to whether their row went. */
export async function removeTeamMember(page, name) {
  await page.getByRole("button", { name: `Remove ${name} from the team`, exact: true }).click();
  return page
    .locator(".ad-team-member-row", { hasText: name })
    .waitFor({ state: "detached", timeout: 10000 })
    .then(() => true)
    .catch(() => false);
}

/** Rows of the audit log table, once it has loaded. */
export async function auditRows(page) {
  await page.locator(".ad-audit-row").or(page.locator(".ui-empty")).first().waitFor({ timeout: 15000 });
  return page.locator(".ad-audit-row").count();
}

/** Picks a value in one of the audit log's filters ("Event", "Person" or "Period"); waits for the table to answer. */
export async function auditFilter(page, filter, option) {
  await page.getByRole("combobox", { name: filter, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(300);
  return auditRows(page);
}
