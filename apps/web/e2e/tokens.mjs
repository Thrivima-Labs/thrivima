// E2E (R5, F35): Account settings › Personal access tokens.
// @e2e-modes: server local
//
// Usage: node e2e/tokens.mjs [url] [outDir]
//
// Server: the account menu and the palette open #/account/tokens; a token is
// made with a name and an expiry, its secret is shown once with a Copy
// button and works as a Bearer token against /api/auth/me; the list shows
// created, last used and expiry; "Connect an AI agent" has the Claude Code,
// Gemini CLI and Antigravity setups (hosted and local), the Cursor config and
// the Claude Desktop config filled in with this server and the token; Revoke
// asks first, and the token stops working.
// Local: the account menu row and the palette command are there, disabled
// with "Requires a Thrivima server", and the route says why.
// Screenshots of the page in both themes at 1440 and 1024 px.
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page, context } = await launch({
  permissions: ["clipboard-read", "clipboard-write"],
});
const server = await shell.serverMode(url);
const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
const menuTrigger = () =>
  page
    .locator("header")
    .getByRole("button", { name: /^(Account|Preferences)$/ })
    .first();
const result = { mode: server ? "server" : "local" };

/** Screenshots of the page as it is now, in both themes, at 1440 and 1024 px wide. */
async function shots(name) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      await shot(page, `${name}-${theme}-${width}`, { fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await shell.chooseTheme(page, "dark");
}

if (server) {
  step("register; the account menu opens Personal access tokens");
  const user = await shell.register(page, url);
  await menuTrigger().click();
  await page.getByRole("menuitem", { name: "Personal access tokens" }).click();
  const heading = page.getByRole("heading", {
    name: "Personal access tokens",
    level: 1,
  });
  await heading.waitFor();
  result.route = new URL(page.url()).hash;
  assert(result.route === "#/account/tokens", "the page has a stable route", result.route);
  const empty = page.getByText("No personal access tokens yet");
  assert(await empty.isVisible(), "an empty account offers to make the first token");
  await shot(page, "tk1-empty");

  step("New token: name and expiry; Esc cancels the form");
  await page.getByRole("button", { name: "New token" }).first().click();
  const form = page.getByRole("form", { name: "New personal access token" });
  await form.waitFor();
  await page.keyboard.press("Escape");
  await form.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "New token" }).first().click();
  const name = form.getByLabel("Name");
  assert((await name.inputValue()) === "Claude", "the name is suggested", await name.inputValue());
  await name.fill("Claude Code e2e");
  await form.getByRole("combobox", { name: "Expiration" }).click();
  await page.getByRole("option", { name: "7 days" }).click();
  result.expiryHint = await form.getByText(/The token stops working on/).innerText();
  await shots("tk2-form");
  await form.getByRole("button", { name: "Create token" }).click();

  step("the secret is shown once, with a Copy button");
  const secretBox = page.locator(".ac-secret");
  await secretBox.waitFor();
  const secret = (await secretBox.locator("[data-secret]").innerText()).trim();
  result.secretPrefix = secret.slice(0, 4);
  assert(/^gcp_\S{16,}$/.test(secret), "a gcp_ secret is shown", result.secretPrefix);
  const copyToken = secretBox.getByRole("button", { name: "Copy token" });
  assert(await copyToken.evaluate((b) => b === document.activeElement), "focus moves to its Copy button");
  await copyToken.click();
  await waitUntil(async () => (await clipboard()) === secret, {
    message: "the secret on the clipboard",
  });
  assert((await clipboard()) === secret, "Copy puts the secret on the clipboard");

  step("the list: created, last used, expiry");
  const row = page.locator("tr", { hasText: "Claude Code e2e" });
  await row.waitFor();
  const cells = (await row.locator("td").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  result.row = cells;
  assert(/Claude Code e2e/.test(cells[0]) && /New/.test(cells[0]), "the new token is listed and marked new", cells);
  assert(cells[2] === "Never used", "it has not been used yet", cells);
  assert(/Expires in 7 days/.test(cells[3]), "it expires in 7 days", cells);

  step("Connect an AI agent: the MCP endpoint, then Claude Code, Cursor, Gemini CLI, Antigravity and Claude Desktop, filled in");
  const agent = page.locator(".ac-agent");
  const origin = new URL(url).origin;
  // R7-H: the hosted endpoint first, with its own Copy button; Claude Code connects to it over HTTP.
  const endpoint = (await agent.locator(".ac-endpoint code").innerText()).trim();
  assert(endpoint === `${origin}/api/mcp`, "the card shows this server's MCP endpoint", endpoint);
  await agent.getByRole("button", { name: "Copy MCP endpoint URL" }).click();
  await waitUntil(async () => (await clipboard()) === endpoint, { message: "the endpoint on the clipboard" });
  const code = (await agent.locator("pre").first().innerText()).trim();
  result.claudeCode = code.replace(secret, "gcp_…");
  assert(
    code === `claude mcp add --transport http graphicad ${origin}/api/mcp --header "Authorization: Bearer ${secret}"`,
    "the Claude Code command connects to the hosted endpoint with the token",
    result.claudeCode,
  );
  await agent.getByRole("button", { name: "Copy command" }).click();
  await waitUntil(async () => (await clipboard()) === code, {
    message: "the command on the clipboard",
  });
  await agent.getByRole("radio", { name: "Local (npx)" }).click();
  const localCode = (await agent.locator("pre:visible").first().innerText()).trim();
  assert(localCode === `claude mcp add graphicad --env GC_URL=${origin} --env GC_TOKEN=${secret} -- npx -y @graphicad/mcp`, "Local runs the MCP server with npx", localCode.replace(secret, "gcp_…"));
  await agent.getByRole("radio", { name: "Hosted" }).click();
  await agent.getByRole("tab", { name: "Cursor" }).click();
  const cursor = JSON.parse(await agent.locator("pre:visible").first().innerText())?.mcpServers?.graphicad;
  assert(cursor?.url === `${origin}/api/mcp` && cursor?.headers?.Authorization === `Bearer ${secret}`, "the Cursor config has the endpoint and the Bearer header", { ...cursor, headers: "…" });
  await shots("tk3-hosted-cursor");
  // Gemini CLI and Antigravity take a static Bearer header, so both offer Hosted and Local.
  await agent.getByRole("tab", { name: "Gemini CLI" }).click();
  const gemini = (await agent.locator("pre:visible").first().innerText()).trim();
  assert(gemini === `gemini mcp add --transport http graphicad ${origin}/api/mcp --header "Authorization: Bearer ${secret}"`, "the Gemini CLI command connects to the hosted endpoint with the token", gemini.replace(secret, "gcp_…"));
  await agent.getByRole("tab", { name: "Antigravity" }).click();
  const anti = JSON.parse(await agent.locator("pre:visible").first().innerText())?.mcpServers?.graphicad;
  assert(anti?.serverUrl === `${origin}/api/mcp` && anti?.headers?.Authorization === `Bearer ${secret}`, "the Antigravity config has serverUrl and the Bearer header", { ...anti, headers: "…" });
  assert((await agent.locator(".ac-client:visible").count()) === 1, "only the chosen client's panel takes space (no gap under the tabs)");
  await shots("tk3-hosted-antigravity");
  await agent.getByRole("radio", { name: "Local (npx)" }).click();
  const antiLocal = JSON.parse(await agent.locator("pre:visible").first().innerText())?.mcpServers?.graphicad;
  assert(antiLocal?.command === "npx" && antiLocal?.env?.GC_URL === origin && antiLocal?.env?.GC_TOKEN === secret, "the local Antigravity config runs npx with GC_URL/GC_TOKEN", { ...antiLocal, env: "…" });
  await agent.getByRole("tab", { name: "Gemini CLI" }).click();
  const geminiLocal = (await agent.locator("pre:visible").first().innerText()).trim();
  assert(geminiLocal === `gemini mcp add graphicad npx -y @graphicad/mcp -e GC_URL=${origin} -e GC_TOKEN=${secret}`, "the local Gemini CLI command runs npx with the token in its environment", geminiLocal.replace(secret, "gcp_…"));
  await agent.getByRole("radio", { name: "Hosted" }).click();
  await agent.getByRole("tab", { name: "Claude Desktop" }).click();
  const desktop = JSON.parse(await agent.locator("pre:visible").first().innerText());
  const entry = desktop?.mcpServers?.graphicad;
  assert(
    entry?.command === "npx" && entry?.args?.join(" ") === "-y @graphicad/mcp" && entry?.env?.GC_URL === origin && entry?.env?.GC_TOKEN === secret,
    "the Claude Desktop config has mcpServers.graphicad with npx @graphicad/mcp and GC_URL/GC_TOKEN",
    { ...entry, env: { ...entry?.env, GC_TOKEN: "…" } },
  );
  await agent.getByRole("button", { name: "Copy configuration" }).click();
  await waitUntil(async () => (await clipboard()).includes('"mcpServers"'), {
    message: "the config on the clipboard",
  });
  await shots("tk3-created");

  step("the secret works as a Bearer token; the list then shows when it was used");
  const me = await fetch(new URL("api/auth/me", url), {
    headers: { authorization: `Bearer ${secret}` },
  });
  const meBody = me.ok ? await me.json() : null;
  result.bearer = me.status;
  assert(me.status === 200 && meBody?.user?.email === user.email, "GET /api/auth/me with the token answers as this user", { status: me.status, email: meBody?.user?.email });
  await page.getByRole("button", { name: /Done, I copied it/ }).click();
  assert(!(await page.locator("[data-secret]").count()), "Done hides the secret for good");
  const codeAfter = await agent
    .locator("pre")
    .first()
    .innerText()
    .catch(() => "");
  await page.reload();
  await heading.waitFor();
  const used = (await page.locator("tr", { hasText: "Claude Code e2e" }).locator("td").nth(2).innerText()).trim();
  result.lastUsed = used;
  assert(used !== "Never used" && used.length > 0, "Last used shows when the token was used", used);
  assert(!(await page.locator("[data-secret]").count()), "a reload never shows the secret again");
  result.placeholderAfterDone = /Bearer gcp_your_token/.test(await page.locator(".ac-agent pre").first().innerText());
  assert(result.placeholderAfterDone, "afterwards the agent setup shows a placeholder token", codeAfter.slice(0, 60));

  step("the palette finds the page from the dashboard");
  await page.goto(`${url}#/`);
  await page.getByRole("button", { name: "New document" }).first().waitFor();
  await shell.palette(page, "Personal access tokens");
  await heading.waitFor();
  assert(new URL(page.url()).hash === "#/account/tokens", "the palette command opens #/account/tokens", page.url());

  step("Revoke asks first; the token stops working");
  await page.getByRole("button", { name: "Revoke Claude Code e2e" }).click();
  const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "Revoke Claude Code e2e?" });
  await confirm.waitFor();
  await shot(page, "tk4-revoke-confirm");
  await confirm.getByRole("button", { name: "Revoke token" }).click();
  await page.locator("tr", { hasText: "Claude Code e2e" }).waitFor({ state: "detached" });
  const after = await fetch(new URL("api/auth/me", url), {
    headers: { authorization: `Bearer ${secret}` },
  });
  result.afterRevoke = after.status;
  assert(after.status === 401, "a revoked token is refused", after.status);
  assert(await page.getByText("No personal access tokens yet").isVisible(), "the list is empty again");
} else {
  step("local: the account menu shows Personal access tokens, disabled with the reason");
  await shell.freshLocal(page, url);
  await menuTrigger().click();
  const item = page.getByRole("menuitem", { name: "Personal access tokens" });
  await item.waitFor();
  result.disabled = await item.getAttribute("aria-disabled");
  assert(result.disabled === "true", "the row is disabled", result.disabled);
  await item.hover();
  const tip = page.getByRole("tooltip").filter({ hasText: "Requires a Thrivima server" });
  assert(
    await tip
      .first()
      .waitFor({ timeout: 3000 })
      .then(
        () => true,
        () => false,
      ),
    "its tooltip says it requires a Thrivima server",
  );
  await shot(page, "tk-local-menu");
  for (let i = 0; i < 3 && (await page.getByRole("menu").count()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }

  step("local: the palette lists it, disabled with the reason");
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder("Type a command…");
  await input.fill("Personal access tokens");
  const paletteRow = page.locator(".sh-palette-item", { hasText: "Personal access tokens" }).first();
  await paletteRow.waitFor();
  result.paletteRow = (await paletteRow.innerText()).replace(/\s+/g, " ");
  assert(/Requires a Thrivima server/.test(result.paletteRow) && (await paletteRow.getAttribute("aria-disabled")) === "true", "the palette row is disabled and says why", result.paletteRow);
  await page.keyboard.press("Escape");

  step("local: the route explains itself");
  await page.goto(`${url}#/account/tokens`);
  const why = page.getByText("Personal access tokens need a Thrivima server", {
    exact: true,
  });
  assert(
    await why.waitFor({ timeout: 5000 }).then(
      () => true,
      () => false,
    ),
    "#/account/tokens says tokens need a server",
  );
  await shots("tk-local-route");
}

await context.clearPermissions().catch(() => {});
await finish(browser, result);
