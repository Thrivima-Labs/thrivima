/**
 * The home's four ready-made designs (SIMPLE_EXAMPLES in ../make.ts): a tap opens one at once, free, with no request to
 * the Assistant. Each is one Component exactly as the Assistant's own tools make it (recipes.ts, checked by
 * designs.test.ts), its sizes in variables, so "make it taller" is one number. It loads when it is asked for.
 */
import type { Document, Tab } from "../../../doc/types";
import { sparesData } from "../../phone/warm";
import type { SimpleExampleId } from "../make";

const RAW: Record<SimpleExampleId, () => Promise<{ default: string }>> = {
  phone: () => import("./phone.json?raw"),
  pen: () => import("./pen.json?raw"),
  tag: () => import("./tag.json?raw"),
  hook: () => import("./hook.json?raw"),
};

export const exampleTab = async (id: SimpleExampleId): Promise<Tab> => JSON.parse((await RAW[id]()).default) as Tab;

/** All four, a few kilobytes, while the home is idle: a tap then needs nothing fetched, and opens without internet too. */
export async function warmExamples(): Promise<void> {
  if (sparesData()) return;
  // What does not come now is asked for again at the tap.
  await Promise.all(Object.values(RAW).map((load) => load().catch(() => undefined)));
}

/** Keys in one order: this browser, the kernel and the server each write their own. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;

/** Whether a document still is the example and nothing else, so that a second tap opens it instead of making another. */
export function isUntouched(doc: Pick<Document, "tabs" | "variables">, tab: Tab): boolean {
  const tabs = Object.values(doc.tabs);
  return tabs.length === 1 && !Object.keys(doc.variables ?? {}).length && JSON.stringify(sorted(tabs[0])) === JSON.stringify(sorted(tab));
}
