// Viewport helpers (contract C10, owner S1): the 3D canvas and view commands.
/** The 3D canvas of the active tab; the contract keeps exactly one per view. */
export function canvas(page) {
  return page.locator(".studio-view canvas, .scad-tab canvas").first();
}

/** Centre of the canvas in page coordinates, plus its size. */
export async function canvasCenter(page) {
  const c = canvas(page);
  await c.waitFor();
  const b = await c.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, width: b.width, height: b.height };
}

/** Clicks the canvas `dx, dy` CSS px from its centre (a pick in the view). */
export async function clickAt(page, dx = 0, dy = 0) {
  const c = await canvasCenter(page);
  await page.mouse.click(c.x + dx, c.y + dy);
  // The pick resolves on the next frame and the selection chips follow it.
  await page.waitForTimeout(300);
}

const MENU = { iso: "Isometric", isometric: "Isometric", top: "Top", front: "Front", right: "Right", back: "Back", left: "Left", bottom: "Bottom" };

/** Standard view by name ("Top", "Iso"/"Isometric", "Front"…) from the viewport's Views menu (plan §3.10). */
export async function setView(page, name) {
  const key = name.toLowerCase();
  if (!MENU[key]) throw new Error(`unknown view "${name}"`);
  await viewsMenu(page, MENU[key]);
}

/** Fit all, from the Views menu. */
export async function fit(page) {
  await viewsMenu(page, "Fit");
}

async function viewsMenu(page, item) {
  await page.getByRole("button", { name: "Views", exact: true }).first().click();
  await page.getByRole("menuitem", { name: item, exact: true }).first().click();
  await settleCamera(page);
}

// Camera moves tween for 300–400 ms (plan §2.6).
const settleCamera = (page) => page.waitForTimeout(450);
