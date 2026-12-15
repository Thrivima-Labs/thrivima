// E2E (server mode): two users in one document; Bob is notified of the share,
// then follows Ada's tab and camera.
// Usage: node e2e/follow.mjs [url] [outDir]
import { args, assert, finish, launch, newPage, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as co from "./lib/collab.mjs";

const { url } = args();
const viewport = { width: 1280, height: 800 };
const { browser, page: ada } = await launch({ viewport, label: "Ada" });
const bob = await newPage(browser, { viewport, label: "Bob" });

step("two accounts");
await shell.register(ada, url, { name: "Ada", prefix: "ada" });
const bobUser = await shell.register(bob, url, { name: "Bob", prefix: "bob" });

step("Ada shares a document with Bob");
const docId = await shell.newDocument(ada);
await shell.waitLive(ada);
await co.shareWith(ada, docId, bobUser.email, "editor");

step("Bob is notified");
const rows = await co.notifications(bob);
const notification = rows[0] ?? "";
assert(notification.trim().length > 0, "notification text is not empty", notification);

step("Bob follows Ada");
await shell.openDocument(bob, url, docId);
await shell.waitLive(bob);
const avatars = await co.followFirst(bob);
// Ada changes tab and view; Bob's view follows both.
await shell.openElementTab(ada, "Component");
await vp.setView(ada, "Top");
const following = await co.followingCount(bob, { atLeast: 1 });
await shot(ada, "fo-a");
await shot(bob, "fo-b");
assert(following >= 1, "following ≥ 1", following);

await finish(browser, { notification, avatars, following });
