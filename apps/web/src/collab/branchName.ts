/**
 * Branch names, checked before the server sees them (usability critic: a
 * name with a space was refused only after a round trip, with no way out).
 * gc-server accepts letters, digits, '-', '_', '.' and '/', at most 100
 * characters, not starting or ending with '/' (store/vcs.rs). Pure, so
 * vitest covers it.
 */

const ALLOWED = /^[\p{L}\p{N}\-_./]+$/u;

/** A name the server accepts, made from what was typed: "My idea!" reads "my-idea". */
export function suggestBranchName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-_./]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-/]+|[-/]+$/g, "")
    .slice(0, 100);
}

/** Why `name` cannot be a new branch, in words, or null when it can. */
export function branchNameProblem(name: string, taken: readonly string[] = []): string | null {
  const n = name.trim();
  if (!n) return "Enter a branch name";
  if (n.length > 100) return "Use at most 100 characters";
  if (!ALLOWED.test(n) || n.startsWith("/") || n.endsWith("/")) {
    const s = suggestBranchName(n);
    return s && s !== n ? `Use letters, digits, - _ . and / only, for example “${s}”` : "Use letters, digits, - _ . and / only";
  }
  if (taken.some((t) => t === n)) return `There is already a branch called ${n}`;
  return null;
}
