/**
 * Registers the Document variables panel (F18) in the document's dock, below
 * the rail's divider with the other document panels, so it is there in every
 * tab, and its palette command. Local and server mode alike: the variables
 * are ops on the document.
 */
import { FileSliders } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { DocSession } from "../doc/session";
import { useCommands, useDockPanel, useDockStore } from "../ui";
import type { ShellCommand } from "../shell/commandMeta";
import { VIEW_ONLY } from "../partstudio/disabled";
import { DocVariablesPanel } from "./DocVariablesPanel";
import { docVariables } from "./scope";

/** The panel's id: the Component's Variables panel links here. */
export const DOC_VARIABLES_PANEL = "doc-variables";

export function DocVariablesDock({ session, readOnlyReason }: { session: DocSession; readOnlyReason?: string }) {
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const store = useDockStore();
  const doc = session.doc();
  const vars = docVariables(doc);
  const role = session.role();
  const reason = readOnlyReason ?? (role === "viewer" || role === "commenter" ? VIEW_ONLY : null);
  const count = Object.keys(vars).length;

  useDockPanel(
    {
      id: DOC_VARIABLES_PANEL,
      label: "Document variables",
      icon: FileSliders,
      group: "document",
      order: 5,
      description: "Named values every Component in this document can use, such as a bolt pattern's pitch.",
      badge: () => count || null,
      badgeLabel: (n) => (n === 1 ? "1 document variable" : `${n} document variables`),
      render: () => <DocVariablesPanel doc={session.doc()} readOnlyReason={reason} apply={(op) => session.apply(op)} />,
    },
    // The panel also lists where each variable is used, so any edit to the document can change it.
    [doc, reason, count],
  );

  const commands = useMemo<ShellCommand[]>(
    () => [
      {
        id: "panel.docVariables",
        label: "Document variables",
        group: "panel",
        icon: FileSliders,
        keywords: ["variables", "user parameters", "global variables", "shared", "parameters"],
        description: "Show or hide the variables every Component in this document shares.",
        run: () => store?.toggle(DOC_VARIABLES_PANEL),
      },
    ],
    [store],
  );
  useCommands("document", commands, [store]);
  return null;
}
