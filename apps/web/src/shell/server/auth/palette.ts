/**
 * The sign-in showcase's 3D colours. They are tokens (`--auth-3d-*` in
 * styles/viewport-tokens.css) like every colour in the app, read from the
 * stylesheet the first time a scene asks; the scenes only load after it.
 */
export type SceneToken = `--auth-3d-${string}`;

const cache = new Map<SceneToken, string>();

/** A scene colour as CSS text for three.js; a missing token draws grey (and is not cached, so a late stylesheet still wins). */
export function sceneColor(token: SceneToken): string {
  const hit = cache.get(token);
  if (hit) return hit;
  const value = typeof document === "undefined" ? "" : getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  if (!value) return "grey";
  cache.set(token, value);
  return value;
}
