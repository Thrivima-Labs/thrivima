/**
 * A Component's variable scope with the document's variables in it (F18),
 * as one stable map: the same object while neither set of variables changes,
 * so memos and cache keys that take it stay put.
 */
import { useMemo } from "react";
import type { Document } from "../doc/types";
import { local } from "../kernel/local";
import { docVariables, studioScope } from "./scope";

export { docVariables } from "./scope";

export function useStudioScope(doc: Pick<Document, "variables">, own: Record<string, string>): Record<string, string> {
  const docVars = docVariables(doc);
  const key = JSON.stringify([docVars, own]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => studioScope(docVars, own, local.expr), [key]);
}
