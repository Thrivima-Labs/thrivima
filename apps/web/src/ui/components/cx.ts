/** Joins class names, skipping falsy parts. */
export function cx(...parts: Array<string | false | null | undefined | 0>): string {
  return parts.filter(Boolean).join(" ");
}

/** Icon props every component uses: Lucide's grid at a fixed 1.75 px stroke (plan section 2.4). */
export { ICON_STROKE } from "../icons/defaults";
