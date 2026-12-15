/**
 * The workspace a Talk request changes: always the tab the user is on now.
 *
 * The Assistant panel, and the voice session in it, stay mounted when the
 * user switches Components, so a factory captured when Talk started kept
 * changing the first Component: "make a pencil box" said in Component 4
 * was built in Component 3. Each request asks for the current one instead.
 */
import type { WorkspaceFactory } from "../agent/loop";

export function currentWorkspace(get: () => WorkspaceFactory | null): WorkspaceFactory {
  return (o) => {
    const factory = get();
    if (!factory) throw new Error("Talk has no Component to change here.");
    return factory(o);
  };
}
