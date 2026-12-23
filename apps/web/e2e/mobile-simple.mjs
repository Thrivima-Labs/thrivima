// E2E (mobile-simple): a phone's simple view (docs/design/mobile-chat.md §7), signed out.
//   a. the front door opens as a guest on one question, with nothing off the screen and every control 44 px or more;
//   b. an example opens a finished design at once: its picture first, then the design with its size and what to do next;
//      nothing is sent, no coins are used, and the same example again is the same design until it is changed;
//      typed words say what they cost and Make it starts them; the wait says what is happening; the design has no tools
//      on it; a question has no tick and asks for an answer;
//   c. what goes wrong is said in plain words with one button, the words are back in the box and the box does not offer
//      the same thing twice; coins that came back are said to have; "Sign up free" opens the sign-up form, and backing
//      out sends the next request, not the old words; a guest's coins come once: the number at the top, the box, the
//      card and the coins page agree the moment a request is refused, and none speaks of a day (nor where a server still
//      gives so many a day do they stop doing so);
//   d. coins: the price stands beside the words before anything is sent; short of coins the button is See coins, nothing
//      is sent and the words stay; a bigger job asks first, on Carry on; the chat says what each answer took;
//   e. Stop stops, and nothing is sent again;
//   f. a finished design: "You made it!" once, Save (a file for a printer, a picture), chips that fill the box, Undo only
//      after a change, Redo, and See all of it only when the design got away;
//   g. Expert view, only in the Menu, brings the full layout; Back to simple view returns; a reload keeps the choice;
//   h. an invitation's link and "Sign in" still open the sign-in page, and a desktop never opens as a guest.
// The server is faked here (page.route), solids included, so no gc-server and no network are needed.
// @e2e-modes: local
// Usage: node e2e/mobile-simple.mjs [url] [outDir]
import { args, assert, finish, launch, newPage, shot, step, waitUntil } from "./lib/common.mjs";
import { touchscreen } from "./lib/mobile.mjs";

const { url } = args();
const { browser, context } = await launch();
await context.close();
const PHONE = { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, phoneView: "simple", allowConsole: [/\b40[1249]\b/, /\b502\b/] };
/** Words for whoever sets the Assistant up, never for the person making something. */
const JARGON = /\b(API|key|keys|model|host|base URL|provider|kernel|server|token|credits?)\b/i;

const tomorrow = (Math.floor(Date.now() / 864e5) + 1) * 864e5;
const MODEL = { default: true, family: "", free: true, id: "pm_e2e", label: "Test", model: "test", provider: "openai", provider_label: "Test" };
/** A guest: so many coins, once. Every request costs the same, and that is exact. `own`: theirs, while others used up the day. */
const GUEST = (left = 50, own = left) => ({ left, total: 50, period: "once", period_left: own, resets_at: null, today_left: null, today_total: null, today_resets_at: null, fixed: true, prices: { small: 5, medium: 5, large: 5 }, signup_total: 100, signup_day: 12, signup_month: 50 });
/** The same on a server that gives a guest so many a day. */
const DAILY = (left = 10) => ({ left, total: 10, period: "day", period_left: left, resets_at: tomorrow, fixed: true, prices: { small: 5, medium: 5, large: 5 }, signup_total: 12, signup_day: 12, signup_month: 50 });
/** What coins that come once must never speak of. */
const DAYS = /\b(today|tomorrow|daily|a day|new coins)\b/i;
/** An account: "up to", by the size of the request. */
const ACCOUNT = (left = 46) => ({ left, total: 50, period: "month", resets_at: tomorrow, today_left: left, today_total: 50, today_resets_at: tomorrow, fixed: false, prices: { small: 2, medium: 5, large: 12 } });

// ------------------------------------------------------------------ a stand-in for the geometry kernel

const b64 = (a) => Buffer.from(a.buffer).toString("base64");
/** A box from `at`, `size` mm, as the server sends a body: 24 corners, 12 triangles, 6 named faces. */
function boxBody(id, name, at, size) {
  const P = [], N = [], I = [], faces = [], edges = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [0, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      const base = P.length / 3;
      const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => {
        const p = [0, 0, 0];
        p[axis] = at[axis] + side * size[axis];
        p[u] = at[u] + a * size[u];
        p[v] = at[v] + b * size[v];
        return p;
      });
      const normal = [0, 0, 0];
      normal[axis] = side ? 1 : -1;
      for (const c of corners) P.push(...c), N.push(...normal);
      const start = I.length;
      I.push(...(side ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((k) => base + k));
      faces.push({ ref: `face:${id}:${axis}${side}`, start, count: 6, type: "plane", area: size[u] * size[v], origin: corners[0], normal });
      edges.push({ ref: `edge:${id}:${axis}${side}`, points: b64(new Float32Array([...corners, corners[0]].flat())) });
    }
  }
  return { id, name, kind: "solid", positions: b64(new Float32Array(P)), normals: b64(new Float32Array(N)), indices: b64(new Uint32Array(I)), faces, edges, mass: { volume: size[0] * size[1] * size[2], area: 1, centroid: at } };
}
/** Every extrude in the document, with the draft's ops on top, as a box beside the last; every feature is fine. */
function rebuild(body) {
  const features = { ...body.document.tabs[body.tab_id].kind.features };
  const apply = (op) => {
    if (op.op === "batch") op.ops.forEach(apply);
    else if (op.op === "add_feature") features[op.feature.id] = op.feature;
    else if (op.op === "delete_feature") delete features[op.feature];
  };
  (body.preview ?? []).forEach(apply);
  const list = Object.values(features);
  return {
    bodies: list.filter((f) => f.kind === "extrude").map((f, i) => boxBody(f.id, f.name, [i * 70 - 30, -20, 0], [60, 40, 30])),
    features: Object.fromEntries(list.map((f) => [f.id, { status: "ok" }])),
    planes: {},
  };
}

// ------------------------------------------------------------------ the rest of the server

/** A spoken answer, as a model streams it. */
const SAYS = (text) => ({ sse: `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n` });
const refuse = (details, message = "x") => [402, { error: { code: "ai_limit", message, details: { resets_at: tomorrow, ...details } } }];
const LIMIT = refuse({ kind: "guest_messages", tier: "guest", signup: true, period: "once", resets_at: undefined }, "You've used your 50 free coins. Sign up free to get 100 more.");
const DAY = refuse({ kind: "guest_messages", tier: "guest", signup: true }, "Today's free coins are used up. Sign up free to keep going.");
const WIFI = refuse({ kind: "guest_messages", tier: "guest", signup: true, shared: true });
const SHORT = refuse({ kind: "coins", tier: "free", needed: 5, left: 3 });
const QUOTE = refuse({ kind: "quote", tier: "free", coins: 5 });
const EVERYONE = refuse({ kind: "guest_budget", tier: "guest", signup: true });
/** What the allowance says after such a refusal. */
const met = (chat, coins) => ({ coins, refusal: { ...chat[1].error.details, message: chat[1].error.message } });
const REFUSED = [502, { error: { code: "upstream_error", message: "the model host rejected the API key" } }];
const BUSY = refuse({ kind: "busy", tier: "guest" }, "The model host is busy.");

/** Answers for the server's side of a visit. `scene.chat`: what the next request to the Assistant gets; `scene.coins`: null for a server without them; `scene.meets`: what the balance is once a request was refused. */
async function fakeServer(p, scene) {
  scene.sent ??= [];
  scene.refunds ??= [];
  // By path: the dev server also serves the app's own modules under /src/api/.
  await p.context().route((u) => u.pathname.startsWith("/api/"), (route) => {
    const req = route.request();
    const at = new URL(req.url());
    const json = (status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const coins = scene.coins === undefined ? GUEST() : scene.coins;
    switch (at.pathname) {
      case "/api/health": return json(200, { status: "ok", guest_geometry: true, gemini: false });
      case "/api/ai/platform-models": return json(200, { default: MODEL.id, tier: "guest", models: scene.models ?? [MODEL] });
      case "/api/ai/allowance": return json(200, { tier: scene.tier ?? "guest", metered: true, paused: false, state: "ok", talk: false, messages: { left: 2, total: 2, resets_at: coins?.period === "once" ? null : tomorrow }, ...(coins ? { coins } : {}), ...(scene.refusal ? { refusal: scene.refusal } : {}) });
      case "/api/ai/coins": return json(200, { coins, recent: at.searchParams.get("request") ? [{ request: at.searchParams.get("request"), at: Date.now(), size: "medium", price: 5, used: scene.used ?? 5, refunded: scene.refunds.includes(at.searchParams.get("request")), settled: true }] : scene.past ?? [] });
      case "/api/ai/coins/refund": {
        const { request } = JSON.parse(req.postData());
        // The server gives them back only so often in a day.
        if (scene.enoughRefunds) return json(409, { error: { code: "conflict", message: "coins have come back often enough for today" } });
        scene.refunds.push(request);
        return json(200, { request, returned: 5, coins });
      }
      case "/api/platform/chat": {
        scene.sent.push({ size: req.headers()["x-gc-size"], request: req.headers()["x-gc-request"] });
        if (scene.after) scene.coins = scene.after;
        if (scene.meets) Object.assign(scene, scene.meets);
        return scene.chat.sse ? route.fulfill({ status: 200, contentType: "text/event-stream", body: scene.chat.sse }) : json(...scene.chat);
      }
      case "/api/guest/regenerate": {
        const solid = rebuild(JSON.parse(req.postData()));
        return scene.holdSolid ? new Promise((f) => setTimeout(f, scene.holdSolid)).then(() => json(200, solid)) : json(200, solid);
      }
      case "/api/auth/me": return json(401, { error: { code: "unauthorized", message: "sign in" } });
      default: return json(404, { error: { code: "not_found", message: "none" } });
    }
  });
}

const scene = { chat: LIMIT };
const p = await newPage(browser, { ...PHONE, label: "phone" });
// A file saved while this runs must not redraw the page in the middle of a tap: what the dev server says about saved
// files stops here. Its other messages go through (a cold server asks for one reload when it finds a new dependency).
await p.context().routeWebSocket(/\/\?token=/, (ws) => {
  const server = ws.connectToServer();
  server.onMessage((m) => {
    const { type, triggeredBy } = JSON.parse(String(m));
    if (type !== "update" && !triggeredBy) ws.send(m);
  });
});
await fakeServer(p, scene);
const button = (name) => p.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
const card = () => p.locator(".ai-phone-status");
const question = () => p.getByRole("textbox", { name: "What do you want to make?" });
const box = () => p.getByRole("textbox", { name: "Message the assistant", disabled: false });
const script = (s) => p.evaluate((v) => { window.__gcAssistantScript = v; }, s);
/** The Assistant makes a box: an outline, its height, and what it says about it. */
const makes = (name, x, say) => [
  { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: `${name} outline`, entities: [{ type: "rectangle", id: "r", center: [x, 0], width: 60, height: 40, fixed: true }] } }] },
  { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 30, name } }] },
  { wait: 300, say },
];
/** Visible controls under 44 px on a side, and how far the page runs past the screen. */
const fit = () =>
  p.evaluate(() => ({
    small: [...document.querySelectorAll("button, a[href], textarea")]
      // Two are drawn slim with a finger's room round them (::before): the sheet's grip, and Read all in its card.
      .filter((e) => e.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) && !e.matches(".ai-card-more, .phone-chat-handle"))
      .map((e) => ({ name: e.getAttribute("aria-label") || e.textContent.trim().slice(0, 30), r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && (r.height < 43.5 || r.width < 43.5))
      .map(({ name, r }) => `${name} ${Math.round(r.width)}×${Math.round(r.height)}`),
    over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
/** How many filled lime controls there are: one at most, always. */
const lime = () =>
  p.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--accent-solid)";
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [...document.querySelectorAll("button")].filter((e) => e.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) && getComputedStyle(e).backgroundColor === want).map((e) => e.getAttribute("aria-label") || e.textContent.trim());
  });
/** Colours fade over a tenth of a second: the one lime control, once it has settled. */
const limeIs = async (want) => {
  await waitUntil(async () => (await lime()).join() === want, { timeout: 3000, interval: 60, message: want }).catch(() => {});
  return (await lime()).join() === want;
};
const home = async () => {
  await p.goto(`${url}#/`);
  await p.reload();
  await button("Make it").waitFor({ timeout: 30000 });
};
const make = async (words) => {
  await question().fill(words);
  await button("Make it").tap();
};

step("a. the front door: one question, no sign-in wall");
await p.goto(url);
await button("Make it").waitFor({ timeout: 30000 });
assert(await p.getByRole("heading", { name: "What do you want to make?" }).isVisible(), "the question is on the first screen");
assert((await p.locator('input[type="password"], [role="dialog"]').count()) === 0, "no password field and no dialog in the way");
const makeAt = await button("Make it").boundingBox();
assert(makeAt && makeAt.y + makeAt.height < 640, "Make it shows without scrolling", makeAt);
assert((await button("Expert view").count()) === 0 && (await button("Show all tools").count()) === 0, "no door to the expert view on the first screen");
const atHome = await fit();
assert(atHome.over <= 0 && !atHome.small.length, "home: nothing off the screen, every control 44 px or more", atHome);
await shot(p, "simple-home");

step("b. an example is a finished design, at once and free; typed words start with Make it, and the design has no tools");
const designs = () => p.evaluate(() => JSON.parse(localStorage.getItem("graphicad.local.index") ?? "[]").length);
const coinsShown = () => p.locator(".sh-header").getByText("50 coins").isVisible();
// The solid is held back: until it comes, the design's own picture is there.
scene.holdSolid = 1500;
await button("Phone stand").tap();
await p.locator(".sh-example img").waitFor({ timeout: 5000 });
assert(await p.locator(".sh-example img").evaluate((e) => e.decode().then(() => e.naturalWidth > 0)), "the tap shows its picture");
await shot(p, "simple-example-opening");
await card().getByText("Here's a phone stand. 7.5 cm wide and 9 cm tall. Want to change something?").waitFor({ timeout: 40000 });
await p.locator(".sh-example").waitFor({ state: "detached", timeout: 20000 });
await button("Save").waitFor({ timeout: 10000 });
scene.holdSolid = 0;
assert(await button("Bigger").isVisible(), "ideas for a change stand beside Save");
assert((await button("Undo").count()) === 0, "nothing to undo: it cannot be emptied away");
assert(scene.sent.length === 0 && (await coinsShown()), "nothing was sent and no coins were used", scene.sent.length);
await shot(p, "simple-example");
const stand = p.url();
await p.getByRole("link", { name: "Your designs" }).tap();
// Beside the person's designs the examples are a row of words.
const chip = p.locator(".sh-simple-chip", { hasText: "Phone stand" });
await chip.waitFor({ timeout: 30000 });
// A double tap too: the design that is there opens, and there is still only one.
await chip.evaluate((e) => (e.click(), e.click()));
await p.waitForURL(stand, { timeout: 30000 });
await p.locator(".sh-example").waitFor({ state: "detached", timeout: 40000 });
assert((await designs()) === 1, "the same example again is the same design, not a second one", await designs());
await home();
await script([{ wait: 6000, say: "Which phone is it for?" }]);
await question().fill("A phone stand for my desk");
assert(/^5 coins/.test((await p.locator(".tv-cost").first().innerText()).trim()), "its price shows before anything is sent", await p.locator(".tv-cost").first().innerText());
assert(scene.sent.length === 0 && (await p.locator(".sh-doc").count()) === 0, "nothing has started yet");
await button("Make it").tap();
await p.locator(".ai-stage.is-working").waitFor({ timeout: 30000 });
assert(/phone stand/i.test(await p.locator(".ai-stage-prompt").innerText()), "the wait shows the words being worked on");
assert(!JARGON.test(await p.locator(".ai-stage").innerText()), "the wait is in plain words", await p.locator(".ai-stage").innerText());
for (const name of ["Tools", "View", "Show toolbar", "Steps", "Show Features and parts", "Attach", "Undo", "Save", "Show chat", "See the whole design"]) assert((await button(name).count()) === 0, `no ${name} button`);
assert((await p.getByText("Sketch on Top").count()) === 0, "no sketch planes to start from");
assert((await button("Stop").innerText()).trim() === "Stop" && !(await lime()).length, "Stop has its word, and nothing asks for a tap", await lime());
await shot(p, "simple-working");
await card().getByText("Which phone is it for?").waitFor({ timeout: 20000 });
assert((await card().locator("svg").count()) === 0 && (await button("Dismiss").count()) === 0, "a question has no tick and nothing to close");
// The box's old hint fades out over the new one: for a moment there are two.
await p.waitForTimeout(800);
assert((await p.locator(".ai-phone-ph").innerText()) === "Type your answer", "the box asks for the answer", await p.locator(".ai-phone-ph").innerText());
const inDoc = await fit();
assert(inDoc.over <= 0 && !inDoc.small.length, "design: nothing off the screen, every control 44 px or more", inDoc);
await shot(p, "simple-question");

step("b2. the key ring tag takes a name at once and free, from its card or the message box, and Undo takes it back");
/** What the tag in the newest design says. */
const tagSays = () =>
  p.evaluate(() => {
    const find = (o) => (o && typeof o === "object" ? (o.tag4?.params ? o.tag4.params.text.v : Object.values(o).map(find).find(Boolean)) : undefined);
    return Object.entries(localStorage).filter(([k, v]) => k.startsWith("graphicad.local") && v.includes('"tag4"')).map(([, v]) => find(JSON.parse(v)))[0];
  });
const says = async (name, what) => {
  for (let i = 0; i < 40 && (await tagSays()) !== name; i++) await p.waitForTimeout(100);
  assert((await tagSays()) === name, what, await tagSays());
};
const nameBox = () => p.getByRole("textbox", { name: "Your name" });
const putOn = () => p.locator(".ex-name").getByRole("button", { name: "Put it on" });
const sentTo = scene.sent.length;
await home();
await p.locator(".sh-simple-chip", { hasText: "Key ring tag" }).tap();
await card().getByText("Want your own name on it?").waitFor({ timeout: 40000 });
await p.locator(".sh-example").waitFor({ state: "detached", timeout: 20000 });
await button("Save").waitFor({ timeout: 10000 });
assert((await limeIs("Put it on")) && !(await fit()).small.length, "the card has a box for the name and one main button", await lime());
await putOn().tap();
await card().getByText("First type your name.").waitFor({ timeout: 5000 });
await nameBox().fill("മീര");
await card().getByText("It can't make these letters yet.").waitFor({ timeout: 5000 });
await putOn().tap();
assert((await tagSays()) === "NAME", "letters that can't be cut out never reach the design", await tagSays());
await nameBox().fill("Meera");
await putOn().tap();
await card().getByText("It says Meera now.").waitFor({ timeout: 20000 });
await says("Meera", "the name is in the design itself");
await shot(p, "simple-name");
await button("Undo").tap();
await says("NAME", "Undo takes it off");
await button("Redo").tap();
await says("Meera", "Redo puts it on again");
await box().fill("Thiruvananth");
await p.locator(".tv-cost").getByText("This is free.").waitFor({ timeout: 5000 });
await p.locator(".ai-phone-row").getByRole("button", { name: "Put it on" }).tap();
await card().getByText(/It says Thiruvananth now\. The tag is [\d.]+\scm long\./).waitFor({ timeout: 20000 });
await says("Thiruvananth", "a name alone in the message box goes on the tag too, over the one that is there");
await button("Undo").tap();
await says("Meera", "and Undo goes back to the name before");
await box().fill("Make it bigger");
await p.locator(".tv-cost").getByText("5 coins").waitFor({ timeout: 5000 });
assert(await button("Change it").isVisible(), "other words are a request, with its price");
await box().fill("");
assert(scene.sent.length === sentTo && (await coinsShown()), "no name was sent to the Assistant, and none cost a coin", scene.sent.length - sentTo);

step("c. what goes wrong is said plainly, on one button, with the words back in the box");
for (const [name, chat, action, words, starts, meets, number] of [
  ["used-up coins", LIMIT, "Sign up free", /^You've used your 50 free coins\. Sign up free to get 100 more\.$/, GUEST(5), met(LIMIT, GUEST(0)), "0 coins"],
  ["a full Wi-Fi", WIFI, "Sign up free", /^Too many people on this Wi-Fi are using it\. Your 45 coins are safe\. Try again at [\d:]+\s[ap]m, or sign up free\.$/i, GUEST(45), met(WIFI, GUEST(0, 45)), "45 coins"],
  ["everyone's day", EVERYONE, "Sign up free", /^Too many people are using it right now\. Your 45 coins are safe\. Try again at [\d:]+\s[ap]m, or sign up free\.$/i, GUEST(45), met(EVERYONE, GUEST(0, 45)), "45 coins"],
  ["a used-up day", DAY, "Sign up free", /used today's free coins/, DAILY(5), met(DAY, DAILY(0)), "0 coins"],
  ["a refused key", REFUSED, "Try again", /Your coins are back/],
  ["a busy host", BUSY, "Try again", /Lots of people/],
]) {
  scene.chat = chat;
  scene.refunds = [];
  // What the coins page lists: nothing in it may speak of a day either, where coins come once.
  scene.past = [{ request: "before", at: Date.now(), size: "medium", price: 5, used: 5, refunded: false, settled: true }];
  scene.coins = starts;
  scene.meets = meets;
  await home();
  await make(`A hook for ${name}`);
  await card().getByRole("button", { name: action, exact: true }).waitFor({ timeout: 30000 });
  await card().getByText(words).waitFor({ timeout: 10000 });
  assert(!JARGON.test(await card().innerText()), `${name}: plain words`, await card().innerText());
  assert((await p.locator('.phone-chat[data-state="expanded"]').count()) === 0, `${name}: the chat does not jump open`);
  assert((await box().inputValue()) === `A hook for ${name}`, `${name}: the words are back in the box`, await box().inputValue());
  assert(await limeIs(action), `${name}: one lime button, and it is the way on`, await lime());
  assert(scene.refunds.length === (chat === REFUSED ? 1 : 0), `${name}: coins are asked back only for what was tried and failed`, scene.refunds);
  const agree = async (when) => {
    if (!number) return;
    await p.locator(".sh-header").getByText(number, { exact: true }).waitFor({ timeout: 5000 });
    assert((await button("Make it").count()) === 0 && !(await p.locator(".tv-cost").count()), `${name}, ${when}: neither Make it nor a price beside the refusal`);
    if (starts.period === "once") assert(!DAYS.test(await p.locator("body").innerText()), `${name}, ${when}: nothing speaks of a day`, await p.locator("body").innerText());
  };
  await agree("at once");
  await p.reload();
  await card().getByRole("button", { name: action, exact: true }).waitFor({ timeout: 30000 });
  assert((await box().inputValue()) === `A hook for ${name}`, `${name}: and still there after a reload`, await box().inputValue());
  await agree("after a reload");
  await shot(p, `simple-${name.replace(/ /g, "-")}`);
  if (number) {
    // The coins page, from the number itself, says the same; and so does the home, before anything is sent.
    await p.locator(".coin-btn").tap();
    const page = p.getByRole("dialog", { name: "Coins" });
    await page.waitFor({ timeout: 10000 });
    await page.getByText("What things cost").waitFor();
    const said = await page.innerText();
    assert(said.includes(number.split(" ")[0]) && (starts.period === "once" ? !DAYS.test(said) && /free coins/.test(said) : /tomorrow/.test(said)), `${name}: the coins page agrees`, said);
    await shot(p, `simple-${name.replace(/ /g, "-")}-coins`);
    await button("Close").tap();
    await page.waitFor({ state: "hidden" });
    await home();
    await question().fill("Another hook");
    await button(action).waitFor({ timeout: 10000 });
    assert((await button("Make it").count()) === 0 && words.test((await p.locator(".sh-simple-ask").innerText()).trim()), `${name}: the home says it before anything is sent`, await p.locator(".sh-simple-ask").innerText());
    await shot(p, `simple-${name.replace(/ /g, "-")}-home`);
    await question().fill("");
  }
  scene.coins = scene.meets = scene.refusal = scene.past = undefined;
}
// Other words are another request: the card goes, and the button in the box is the way on again.
await box().fill("A small hook");
await p.waitForTimeout(300);
assert((await card().getByRole("button", { name: "Try again" }).count()) === 0 && (await limeIs("Make it")), "changed words put the failure behind them", await lime());
scene.models = [];
await home();
await make("A coat hook");
await card().getByRole("button", { name: "Try again" }).waitFor({ timeout: 30000 });
assert(!JARGON.test(await card().innerText()), "no model: plain words, not setup", await card().innerText());
assert(/coat hook/i.test(await box().inputValue()), "no model: the words stay in the box");
scene.models = undefined;
scene.chat = LIMIT;
scene.meets = met(LIMIT, GUEST(0));
await home();
await make("A key ring tag");
await card().getByRole("button", { name: "Sign up free" }).tap();
await p.locator('input[type="password"]').first().waitFor({ timeout: 30000 });
await p.getByText("Your designs are kept, and you get 100 free coins.").waitFor({ timeout: 10000 });
await p.goBack();
// Back in the design they left, not on another page; its own way back leads home.
await p.locator(".sh-simple-name", { hasText: "Key ring tag" }).waitFor({ timeout: 30000 });
scene.coins = scene.refusal = undefined;
await p.getByRole("link", { name: "Your designs" }).tap();
await button("Make it").waitFor({ timeout: 30000 });
await make("A pen holder");
await card().getByRole("button", { name: "Sign up free" }).waitFor({ timeout: 30000 });
assert(/pen holder/i.test(await box().inputValue()) && !/key/i.test(await box().inputValue()), "back from sign-up, a new request sends its own words", await box().inputValue());

step("d. coins: the price before sending, and See coins when there are too few");
scene.meets = scene.refusal = undefined;
scene.coins = ACCOUNT();
scene.tier = "free";
scene.used = 3;
scene.chat = SAYS("It is a hook for a towel.");
await home();
await make("A hook for my towel");
await card().getByText("It is a hook for a towel.").waitFor({ timeout: 30000 });
assert(scene.sent.at(-1).size === "medium", "a new design is priced as one", scene.sent.at(-1));
await box().fill("How wide is it?");
await p.locator(".tv-cost").getByText("Up to 5 coins").waitFor({ timeout: 5000 });
assert(/You have 46/.test(await p.locator(".tv-cost").innerText()), "what they have stands under what it costs", await p.locator(".tv-cost").innerText());
await box().fill("");
assert((await p.locator(".tv-cost").count()) === 0, "nothing typed, no price");
await box().blur();
await button("Show chat").tap();
await p.locator(".ai-msg-cost", { hasText: "Your coins came back" }).waitFor({ timeout: 10000 });
assert(scene.refunds.includes(scene.sent.at(-1).request), "an answer that makes nothing costs nothing");
await p.waitForTimeout(500);
const inChat = await fit();
assert(!inChat.small.length, "chat: every control 44 px or more", inChat);
await shot(p, "simple-chat");
await button("Hide chat").tap();
scene.enoughRefunds = true;
await box().fill("How deep is it?");
await button("Make it").tap();
await button("Show chat").waitFor({ timeout: 30000 });
await button("Show chat").tap();
await p.locator(".ai-msg-cost", { hasText: "Used 3 coins" }).waitFor({ timeout: 15000 });
assert((await p.locator(".ai-msg-cost").count()) === 2, "and when the server gives none back, the chat says what was used");
await button("Hide chat").tap();
// Closing it goes one step back in the page's history; a reload in the same moment waits for a page that never comes.
await button("Show chat").waitFor({ timeout: 10000 });
await p.waitForTimeout(500);
scene.enoughRefunds = false;
scene.coins = ACCOUNT(3);
await p.reload();
await box().fill("A bigger hook");
await button("See coins").waitFor({ timeout: 30000 });
assert(/This can take up to 5 coins/.test(await p.locator(".tv-cost").innerText()), "it says how many it can take", await p.locator(".tv-cost").innerText());
const before = scene.sent.length;
await box().press("Enter");
await p.getByRole("dialog", { name: "Coins" }).waitFor({ timeout: 10000 });
await shot(p, "simple-get-coins");
await button("Close").tap();
await p.getByRole("dialog", { name: "Coins" }).waitFor({ state: "hidden" });
await button("See coins").tap();
await p.getByRole("dialog", { name: "Coins" }).waitFor({ timeout: 10000 });
await button("Close").tap();
await p.getByRole("dialog", { name: "Coins" }).waitFor({ state: "hidden" });
assert(scene.sent.length === before && (await box().inputValue()) === "A bigger hook", "too few coins: nothing was sent, and the words stay", scene.sent.length - before);
// The balance on this phone was out of date: the server says no, in the same words.
scene.coins = ACCOUNT();
scene.after = ACCOUNT(3);
scene.chat = SHORT;
await home();
await make("A hook for my coat");
await card().getByText("This can take up to 5 coins. You have 3. New coins come tomorrow.").waitFor({ timeout: 30000 });
assert((await limeIs("See coins")), "refused for coins: one way on", await lime());
scene.after = undefined;
scene.coins = ACCOUNT(50);
scene.chat = SAYS("It is a hook for a coat.");
await button("See coins").tap();
await p.getByRole("dialog", { name: "Coins" }).waitFor({ timeout: 10000 });
await button("Close").tap();
await card().getByText("You have enough coins now.").waitFor({ timeout: 10000 });
await card().getByRole("button", { name: "Try again" }).tap();
await card().getByText("It is a hook for a coat.").waitFor({ timeout: 30000 });
assert(true, "back with enough coins, the same words go at a tap");
scene.chat = QUOTE;
await home();
await make("A hook with a shelf");
await card().getByText("up to 5 more coins").waitFor({ timeout: 30000 });
scene.chat = SAYS("Here it is.");
const asked = scene.sent.length;
await card().getByRole("button", { name: "Carry on" }).tap();
await card().getByText("Here it is.").waitFor({ timeout: 30000 });
assert(scene.sent.length === asked + 1 && scene.sent.at(-1).size === "medium", "Carry on goes on at the price it was told", scene.sent.at(-1));
scene.coins = null;
await home();
await question().fill("A hook");
await p.waitForTimeout(300);
assert(!/coin/i.test(await p.locator("body").innerText()), "a server without coins never speaks of them");
scene.coins = undefined;
scene.tier = undefined;

step("e. Stop stops: nothing is sent again");
scene.chat = LIMIT;
await home();
const sentBefore = scene.sent.length;
await script([{ wait: 60000, say: "late" }]);
await make("A hook to stop");
// Stop is under the thumb that sent it: for a moment there is nothing to tap there.
await p.locator(".tv-send[aria-busy='true']").waitFor({ timeout: 30000 });
assert((await button("Stop").count()) === 0, "no Stop yet under the thumb that has just sent it");
await button("Stop").waitFor({ timeout: 30000 });
// The card shown from the tap has a Stop of its own, which goes back to the home; this is the design's.
await p.locator(".sh-making").waitFor({ state: "detached", timeout: 30000 });
await button("Stop").tap();
await card().getByText("Stopped.").waitFor({ timeout: 10000 });
await p.waitForTimeout(1500);
assert(scene.sent.length === sentBefore && (await button("Stop").count()) === 0, "the tap on Stop did not become a new request", scene.sent.length - sentBefore);
assert((await box().inputValue()) === "A hook to stop" && (await limeIs("Make it")), "the stopped words are back in the box, one tap from going again");

step("f. a finished design: keep it, change it, take the change back");
await home();
await script(makes("Box base", 0, "Here is your box: 6 cm wide, 4 cm deep and 3 cm tall."));
await make("A box for my earphones");
await card().getByText("You made it!").waitFor({ timeout: 40000 });
await button("Save").waitFor({ timeout: 20000 });
await p.waitForTimeout(1600);
assert((await limeIs("Save")), "a finished design has one main button: Save", await lime());
assert((await button("Undo").count()) === 0, "no Undo that would leave an empty screen");
assert((await p.locator(".ps-canvas button").filter({ visible: true }).count()) === 0, "nothing stands on the design");
const cleared = () =>
  p.evaluate(async () => {
    const probe = await import("/src/viewport/dev/probe.ts");
    const m = probe.modelBounds();
    const canvas = document.querySelector(".viewport canvas").getBoundingClientRect();
    const cards = [...document.querySelectorAll(".ai-phone-overlay, .phone-chat-layer")].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 2);
    const pts = probe.project([0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => [x ? m.max[0] : m.min[0], y ? m.max[1] : m.min[1], z ? m.max[2] : m.min[2]]))));
    const top = Math.min(...pts.map((q) => q.y)) + canvas.top, bottom = Math.max(...pts.map((q) => q.y)) + canvas.top;
    return { top: Math.round(top - canvas.top), under: Math.round(Math.min(...cards.map((r) => r.top)) - bottom) };
  });
const shown = await cleared();
assert(shown.top >= 0 && shown.under >= 0, "all of the design is between the header and the card", shown);
await shot(p, "simple-done");
await button("Save").tap();
await p.getByRole("dialog", { name: "Save or send" }).waitFor({ timeout: 10000 });
const file = p.waitForEvent("download");
await p.getByRole("button", { name: /^File for 3D printing/ }).tap();
assert(/earphones.*\.3mf$/i.test((await file).suggestedFilename()), "the print file is named after the design", (await file).suggestedFilename());
const picture = p.waitForEvent("download");
await p.getByRole("button", { name: /^Picture/ }).tap();
assert(/earphones.*\.png$/i.test((await picture).suggestedFilename()), "and so is the picture", (await picture).suggestedFilename());
await p.getByText("Picture saved").first().waitFor({ timeout: 10000 });
assert((await p.locator(".ui-toast").count()) === 0, "the sheet says how it went; no notice on top");
await shot(p, "simple-save");
await button("Close").tap();
await p.getByRole("dialog", { name: "Save or send" }).waitFor({ state: "hidden" });
// A chip is words in the box, then one more tap.
const sentSoFar = scene.sent.length;
await button("Bigger").tap();
assert((await box().inputValue()) === "Make it bigger" && scene.sent.length === sentSoFar && (await button("Stop").count()) === 0, "a chip fills the box and sends nothing");
await p.locator(".tv-cost").getByText("5 coins").waitFor({ timeout: 5000 });
assert((await limeIs("Change it")), "the button in the box says what it does, and has the lime", await lime());
assert(await button("Save").isVisible(), "Save stays, only quieter");
await card().getByText("You made it!").waitFor({ state: "hidden", timeout: 5000 });
await script(makes("Lid", 70, "It has a lid beside it now."));
await button("Change it").tap();
await card().getByText("It has a lid beside it now.").waitFor({ timeout: 40000 });
await button("Undo").waitFor({ timeout: 10000 });
assert((await p.getByText("You made it!").count()) === 0, "the praise is for the first one only");
await shot(p, "simple-changed");
const bodies = () => p.evaluate(async () => { const m = (await import("/src/viewport/dev/probe.ts")).modelBounds(); return m ? Math.round(m.max[0] - m.min[0]) : 0; });
assert((await bodies()) === 130, "both parts are on the canvas", await bodies());
await button("Undo").tap();
await button("Redo").waitFor({ timeout: 10000 });
await card().getByText("Undone.").waitFor({ timeout: 5000 });
await p.waitForFunction(async () => { const m = (await import("/src/viewport/dev/probe.ts")).modelBounds(); return m && Math.round(m.max[0] - m.min[0]) === 60; }, null, { timeout: 20000 });
assert((await button("Undo").count()) === 0, "the first version cannot be undone away");
await shot(p, "simple-undone");
await button("Redo").tap();
await button("Undo").waitFor({ timeout: 10000 });
await p.waitForFunction(async () => { const m = (await import("/src/viewport/dev/probe.ts")).modelBounds(); return m && Math.round(m.max[0] - m.min[0]) === 130; }, null, { timeout: 20000 });
assert(true, "Redo brings the change back");
// A finger turns it: what was said leaves by itself. Two fingers can lose it: only then is there a way back to all of it.
const finger = await touchscreen(p);
await finger.drag([120, 200], [184, 224]);
await card().getByText("It has a lid beside it now.").waitFor({ state: "hidden", timeout: 5000 });
await p.waitForTimeout(1200);
assert((await button("See all of it").count()) === 0, "turning it does not lose it");
await finger.two([160, 220], [200, 220], [30, 220], [330, 220]);
await button("See all of it").waitFor({ timeout: 8000 });
await shot(p, "simple-lost");
await button("See all of it").tap();
await button("See all of it").waitFor({ state: "hidden", timeout: 5000 });
await p.waitForTimeout(700);
const again = await cleared();
assert(again.top >= 0 && again.under >= 0, "and it is all in view again", again);
await p.reload();
await button("Save").waitFor({ timeout: 40000 });
assert(!(await card().innerText()).trim() && (await button("Redo").count()) === 0, "opened again later: the same screen, without old news", await card().innerText());

step("g. the expert view, and back");
await button("More actions").tap();
await p.getByRole("dialog", { name: "Menu" }).waitFor({ timeout: 10000 });
await p.getByRole("button", { name: /^Expert view/ }).tap();
await button("Tools").waitFor({ timeout: 10000 });
await p.reload();
await button("Tools").waitFor({ timeout: 30000 });
assert((await p.locator(".sh-doc[data-simple]").count()) === 0, "the expert view stays after a reload");
await button("More actions").tap();
await button("Back to simple view").tap();
await p.locator(".sh-doc[data-simple]").waitFor({ timeout: 10000 });
assert((await button("Tools").count()) === 0, "the simple view is back");

step("h. the sign-in page when it is wanted, and on a desktop");
await home();
await button("Sign in").tap();
await p.locator('input[type="password"]').waitFor({ timeout: 30000 });
await p.reload();
await p.locator('input[type="password"]').waitFor({ timeout: 30000 });
await p.goBack();
await button("Make it").waitFor({ timeout: 30000 });
assert(true, "Back leaves the sign-in page for the first screen");
const invited = await newPage(browser, { ...PHONE, label: "invited" });
await fakeServer(invited, scene);
await invited.goto(`${url}?signup=ada%40example.com`);
await invited.locator('input[type="password"]').first().waitFor({ timeout: 30000 });
const desk = await newPage(browser, { label: "desktop", phoneView: "simple", allowConsole: [/\b40[14]\b/] });
await fakeServer(desk, scene);
await desk.goto(url);
await desk.locator('input[type="password"]').waitFor({ timeout: 30000 });
assert(true, "an invitation opens sign-up on a phone; a desktop opens sign-in");

await finish(browser, {});
