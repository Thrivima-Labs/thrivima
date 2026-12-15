/**
 * Help beside the work (C7, plan M3 task 9): the document page's Help panel
 * in the right dock, the host `openHelp` uses while a document is open, and
 * the document's F1. Rendered once inside DocumentShell's dock provider.
 *
 * F1 is help for the active tool (plan 2.6): a sketch registers its own
 * (deeper scope); with a feature dialog open, its tool; otherwise the open
 * tab's kind. The panel's content loads on first open.
 */
import { CircleHelp, ExternalLink } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { LessonMeta as Lesson } from "../learn/content";
import { openLearnInNewTab, setHelpHost } from "../learn/help";
import { IconButton, runCommand, Spinner, useCommands, useDockPanel, useDockStore } from "../ui";
import type { ShellCommand } from "./commandMeta";
import { lessonNote, startLesson } from "./lessons";

const HelpPanel = lazy(() => import("../learn/HelpPanel"));

/** Each tab kind's own help, for F1 with nothing more specific open. */
export const TAB_HELP: Record<string, string> = { part_studio: "guide:basics", scad: "tool:openscad", assembly: "tool:assembly", drawing: "tool:drawing", bom: "tool:bom" };

/**
 * The help a feature dialog on screen offers, by pressing its own Help button
 * (the dialog knows its tool; FloatingPanel's Help calls openHelp with it).
 * True when there was one.
 */
function openDialogHelp(root: Element | null): boolean {
  const help = root?.querySelector<HTMLButtonElement>('.ui-floating[role="dialog"] .ui-floating-actions button[aria-label="Help"]');
  if (!help || help.getAttribute("aria-disabled") === "true") return false;
  help.click();
  return true;
}

interface HelpState {
  topic: string;
  back: string[];
}

const MAX_BACK = 30;

export function HelpDock({ mode, tabKind, go, mainId }: { mode: "local" | "server"; tabKind?: string; go: (path: string) => void; mainId: string }) {
  const store = useDockStore();
  const [help, setHelp] = useState<HelpState>({ topic: "", back: [] });

  const show = useCallback(
    (topic: string) => {
      setHelp((h) => (h.topic === topic ? h : { topic, back: [...h.back, h.topic].slice(-MAX_BACK) }));
      store?.open("help");
    },
    [store],
  );
  // While this document is open, every openHelp(topic) lands here instead of leaving the page.
  useEffect(() => setHelpHost(show), [show]);

  const back = useCallback(() => setHelp((h) => (h.back.length ? { topic: h.back[h.back.length - 1], back: h.back.slice(0, -1) } : h)), []);
  const onTopic = useCallback((t: string) => setHelp((h) => (h.topic === t ? h : { topic: t, back: [...h.back, h.topic].slice(-MAX_BACK) })), []);
  const begin = useCallback((l: Lesson) => void startLesson(l, go), [go]);
  const here = useCallback((l: Lesson) => void runCommand(`lesson.${l.id}`), []);
  const note = useCallback((l: Lesson) => lessonNote(l, mode), [mode]);

  useDockPanel(
    {
      id: "help",
      // Not "Help": that is the header's menu, and two buttons must not share a name.
      label: "Help topics",
      icon: CircleHelp,
      group: "document",
      order: 100,
      actions: () => <IconButton label="Open in Learn" description="Opens this page on the Learn site in a new browser tab." icon={ExternalLink} size={28} onClick={() => openLearnInNewTab(help.topic)} />,
      render: () => (
        <Suspense
          fallback={
            <div className="sh-help-loading" aria-busy="true">
              <Spinner label="Opening help…" />
            </div>
          }
        >
          <HelpPanel topic={help.topic} onTopic={onTopic} onBack={help.back.length ? back : null} tabKind={tabKind} startLesson={begin} startHere={here} lessonNote={note} />
        </Suspense>
      ),
    },
    [help, tabKind, onTopic, back, begin, here, note],
  );

  const commands = useMemo<ShellCommand[]>(
    () => [
      {
        id: "app.help",
        label: "Help for this tool",
        group: "help",
        icon: CircleHelp,
        shortcut: "F1",
        allowInInput: true,
        description: "Open help on the tool you're using, beside the document.",
        run: () => {
          if (!openDialogHelp(document.getElementById(mainId))) show(TAB_HELP[tabKind ?? ""] ?? "");
        },
      },
      {
        id: "panel.help",
        label: "Help topics panel",
        group: "panel",
        icon: CircleHelp,
        keywords: ["help", "docs", "documentation", "how to", "learn"],
        description: "Show or hide help beside the document.",
        run: () => store?.toggle("help"),
      },
    ],
    [mainId, show, store, tabKind],
  );
  useCommands("document", commands, [tabKind]);
  return null;
}
