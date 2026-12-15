// E2E (server mode): the home page's "Desk organizer" Start tile gives anyone
// their own editable copy of the tour's organizer. A guest gets it in this
// browser (built by the guest kernel); a signed-in user gets a server document.
// Both rebuild all twelve features into one PLA part, and the copy is theirs:
// its width variable changes.
// Usage: node e2e/organizer-sample.mjs [url] [outDir]
import { api, args, assert, finish, launch, newPage, shot, step, waitUntil } from "./lib/common.mjs";
import { docId, register } from "./lib/shell.mjs";
const { url } = args();
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

async function built(p, label) {
  await waitUntil(async () => (await p.locator(".ps-feat-name").count()) >= 12, { timeout: 60000, message: `${label}: the feature tree` });
  await waitUntil(async () => (await p.locator(".ps-parts .ps-part").count()) === 1, { timeout: 120000, message: `${label}: one part` });
  const features = await p.locator(".ps-feat-name").allInnerTexts();
  const failing = await p.locator(".ps-feat.has-error").count();
  const part = (await p.locator(".ps-parts .ps-part").first().innerText()).replace(/\s+/g, " ");
  assert(failing === 0, `${label}: every feature rebuilds`, features);
  assert(/Desk organizer/.test(part), `${label}: the part is the PLA desk organizer`, part);
  return { features: features.length, part };
}

step("a guest opens the Desk organizer from the Start row");
await page.goto(`${url}#/`);
await page.getByRole("button", { name: "Continue as guest" }).click();
// The tour's welcome: explore instead.
const welcome = page.getByRole("dialog", { name: "Welcome to Thrivima" });
await welcome.waitFor({ timeout: 15000 });
await welcome.getByRole("button", { name: /Skip, I.ll explore/ }).click();
await welcome.waitFor({ state: "detached" });
await shot(page, "os0-guest-home");
await page.getByRole("button", { name: /^Desk organizer/ }).click();
await waitUntil(() => docId(page)?.startsWith("local-"), { message: "a local document" });
const guest = await built(page, "guest");
await shot(page, "os1-guest-organizer");

step("a signed-in user opens it as a server document");
const p2 = await newPage(browser, { viewport: { width: 1440, height: 900 }, label: "user" });
await register(p2, url, { prefix: "organizer" });
await p2.getByRole("button", { name: /^Desk organizer/ }).click();
await waitUntil(() => docId(p2) && !docId(p2).startsWith("local-"), { message: "a server document" });
const id = docId(p2);
const user = await built(p2, "user");
await shot(p2, "os2-user-organizer");

step("the copy is the user's own: its width changes");
const { doc } = await api(p2, "GET", `/documents/${id}/branches/main`);
const tab = doc && Object.values(doc.tabs)[0];
assert(tab?.kind?.variables?.width === "170 mm", "the server copy starts 170 mm wide", tab?.kind?.variables);
const set = await api(p2, "POST", `/documents/${id}/branches/main/ops`, { op: { op: "set_variable", tab: tab.id, name: "width", expr: "200 mm" } });
assert(set != null, "the owner sets width = 200 mm", set);

await finish(browser, { guest, user, doc: id });
