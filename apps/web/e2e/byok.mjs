// E2E (server mode): an Assistant key saved to the account (BYOK, docs/security/byok.md).
//   1. Settings → Typing → Other → a custom host → paste a key → "Save to my account": the page
//      shows only ••••last4 and the fingerprint; neither the DOM nor
//      localStorage holds the key.
//   2. Sign out and back in with cleared site data (another device): the
//      saved key is still listed, and a chat reaches the model host with it
//      although the browser never had it.
//   3. Remove: the key is gone from the account.
// @e2e-modes: server
// Usage: node e2e/byok.mjs [url] [outDir]
import http from "node:http";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch();
const KEY = `sk-e2e-byok-${Date.now()}-SECRETVALUE-LAST`;

// A model host on loopback (the proxy allows it) that records the key it was given.
const seen = [];
const host = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({ path: req.url, auth: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "Hello from the saved key." }, finish_reason: "stop" }] }));
  });
});
await new Promise((r) => host.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${host.address().port}/v1`;

step("1. save a key to the account");
const { mode, user } = await shell.start(page, url);
assert(mode === "server", "this flow needs a server", mode);
await shell.newDocument(page);
await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
const panel = page.locator(".ai-agent");
const openSettings = async () => {
  await shell.palette(page, "Assistant");
  await panel.waitFor();
  await panel.getByRole("button", { name: "Settings", exact: true }).click();
  // A host of our own: Typing → Other; its Base URL and Model are under Advanced until the provider is Custom.
  const typing = panel.getByRole("region", { name: "Typing" });
  await typing.getByRole("radio", { name: "Other" }).click();
  if (!(await panel.getByLabel("Base URL", { exact: true }).isVisible().catch(() => false))) await typing.getByRole("button", { name: "Advanced" }).click();
  await panel.getByLabel("Base URL", { exact: true }).waitFor();
};
await openSettings();
await panel.getByLabel("Base URL", { exact: true }).fill(base);
await panel.getByLabel("Model", { exact: true }).fill("mock-model");
// Account mode: the field writes to a draft, not to this browser's settings.
await panel.locator('[data-key-mode="account"]').waitFor();
await panel.getByLabel("API key", { exact: true }).fill(KEY);
await panel.getByRole("button", { name: "Save to my account" }).click();
await panel.locator("[data-saved-key]").waitFor();
const html = await page.content();
const stored = await page.evaluate(() => Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`).join("\n"));
const inputs = await page.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value).join("\n"));
assert(!html.includes(KEY) && !html.includes("SECRETVALUE"), "the page source does not hold the key after save");
assert(!inputs.includes(KEY), "no input still holds the key");
assert(!stored.includes(KEY), "localStorage does not hold the key", stored.slice(0, 400));
assert(/keyOnServer/.test(stored), "settings remember that the key is on the account");
const row = await panel.locator("[data-saved-key]").innerText();
assert(/••••LAST/.test(row) && /fingerprint [0-9a-f]{16}/.test(row), "the saved key shows as last four and fingerprint", row);
await shot(page, "saved");

step("2. another device: sign out, clear site data, sign in, chat");
await shell.signOut(page, url);
// Every key in this browser goes, except having seen the welcome (it would cover the dashboard).
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("graphicad.onboarded", "1");
});
await page.reload();
await shell.signIn(page, user.email, user.password);
await shell.newDocument(page);
await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
// The model settings are per browser; the key is per account.
await openSettings();
await panel.getByLabel("Base URL", { exact: true }).fill(base);
await panel.getByLabel("Model", { exact: true }).fill("mock-model");
await panel.locator("[data-saved-key]").waitFor();
await shot(page, "other-device");
await panel.getByRole("button", { name: "Done" }).last().click();
const composer = page.getByRole("textbox", { name: "Message the assistant" });
await composer.waitFor();
await composer.fill("Say hello");
await composer.press("Control+Enter");
await waitUntil(async () => /Hello from the saved key\./.test(await panel.locator(".ai-msg--assistant:not(.ai-live)").last().innerText().catch(() => "")), { timeout: 30000, message: "the answer" });
assert(seen.length >= 1 && seen.every((s) => s.auth === `Bearer ${KEY}`), "the host got the saved key from the server", seen.map((s) => s.path));
assert(!(await page.content()).includes(KEY), "the key never reached this browser");

step("3. remove it");
await panel.getByRole("button", { name: "Settings", exact: true }).click();
// A custom host keeps Typing on Other, so the saved key's row is shown at once.
await panel.getByRole("button", { name: "Remove", exact: true }).click();
await waitUntil(async () => !(await panel.locator("[data-saved-key]").count()), { message: "the saved key to go" });
await shot(page, "removed");

host.close();
await finish(browser, { mode });
