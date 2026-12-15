// E2E (server mode): the release workflow (revision A), the Team page's
// identity settings, an invitation's sign-up link (Round 4: Resend hands it
// over, it opens sign-up with the address filled in, and registering joins
// the organisation), and the password reset flow.
// Usage: node e2e/enterprise.mjs [url] [outDir] [serverLog]
// Without the server log (where gc-server writes reset links when SMTP is not
// configured) the reset link is not followed.
import { api, args, assert, finish, launch, newPage, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as co from "./lib/collab.mjs";

const { url, serverLog } = args();
const { browser, page } = await launch();

step("register and create a document");
const user = await shell.register(page, url, { name: "Grace Hopper", prefix: "rel" });
const docId = await shell.newDocument(page);
await shell.waitLive(page);
await co.saveVersion(page, docId, "V1");

step("release Component 1 at V1");
// No approvers, so the release is immediate and gets revision A.
await co.openPanel(page, "Releases");
await co.newRelease(page, { item: "Component", partNumber: "GC-1001" });
const release = await co.releaseText(page);
await shot(page, "en1-release");
assert(release.includes("Rev A"), 'release text contains "Rev A"', release);

step("team identity settings");
const scimBase = await co.teamScimBase(page, url);
await shot(page, "en2-admin", { fullPage: true });
assert(scimBase.trim().length > 0, "the SCIM base URL is not empty", scimBase);

step("an invitation's sign-up link: Resend, then sign up from it and join");
const me = await api(page, "GET", "/auth/me");
const org = me.orgs[0];
const invitee = `invited${Date.now()}@example.com`;
const sent = await api(page, "POST", `/orgs/${org.id}/invites`, { email: invitee, role: "member" });
assert(sent.status === "pending" && sent.emailed === false, "the invitation waits (this server sends no email)", sent);
// Made through the API, so the already-open Team page needs a reload to list it.
await co.teamPage(page, url, "members");
await page.reload();
const row = page.locator(".ad-invite-row", { hasText: invitee });
await row.waitFor({ timeout: 10000 });
await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
await row.getByRole("button", { name: /^Resend/ }).click();
await page.locator(".ui-toast", { hasText: "Sign-up link copied" }).first().waitFor({ timeout: 8000 });
const link = await page.evaluate(() => navigator.clipboard.readText());
assert(link === sent.invite.signup_url && link.includes(`signup=${encodeURIComponent(invitee)}`), "Resend copies the invitation's own link", { link, url: sent.invite.signup_url });
await shot(page, "en3-invite-resend");
const guest = await newPage(browser, { label: "invitee" });
await guest.goto(link);
await guest.evaluate(() => localStorage.setItem("graphicad.onboarded", "1"));
await guest.reload();
await guest.getByRole("heading", { name: "Create your account" }).waitFor({ timeout: 15000 });
const prefilled = await guest.getByLabel("Email", { exact: true }).inputValue();
assert(prefilled === invitee, "the link opens sign-up with the invited address filled in", prefilled);
assert(await guest.getByText("You've been invited").isVisible(), "sign-up says why", null);
await shot(guest, "en4-invited-signup");
await guest.getByLabel("Name", { exact: true }).fill("Ivy Invited");
await guest.getByLabel("Password", { exact: true }).fill("a long enough password");
await guest.getByRole("button", { name: "Create account" }).click();
await guest.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 15000 });
const joined = await api(guest, "GET", "/auth/me");
assert(joined.orgs.length === 1 && joined.orgs[0].id === org.id, "registering from the link joins the inviting organisation", joined.orgs);
assert(!new URL(guest.url()).searchParams.has("signup"), "the sign-up parameter is gone after registering", guest.url());
await guest.context().close();
await waitUntil(async () => !(await api(page, "GET", `/orgs/${org.id}/invites`)).some((i) => i.email === invitee), { timeout: 5000, message: "the invitation to be accepted" });

step("password reset request");
await shell.signOut(page, url);
const notice = await shell.forgotPassword(page, user.email);

let reset = "skipped (no server log given)";
if (serverLog) {
  step("password reset link");
  const password = "a brand new password";
  await shell.resetPassword(page, url, { serverLog, email: user.email, password });
  await shell.signIn(page, user.email, password);
  reset = "ok";
}

await finish(browser, { docId, release, scimBase, invite: link, notice, reset });
