/**
 * The Help panel (C7, plan M3 task 9; SH-14, PS-24): Learn's pages in the
 * right dock, beside the work. `openHelp(topic)` and F1 open it at a topic;
 * links between topics stay inside it, with Back. Its home suggests help for
 * the open tab, the lessons (started over this document or a new one) and
 * the assistant, through its registered command.
 *
 * Loaded when the panel first opens.
 */
import { phrase, tn, useLearnText } from "../i18n";
import { ArrowLeft, BookOpen, CircleHelp, GraduationCap, Keyboard, Search, Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { catalog } from "../partstudio/catalog";
import { Button, disabledOf, Icon, IconButton, Input, runCommand } from "../ui";
import { featureKindIcon } from "../ui/icons/cad/core";
import { commandBlockedReason } from "./commandReady";
import type { LessonMeta as Lesson } from "./content";
import { LESSON_INDEX } from "./lessons/index";
import { parseTopic } from "./help";
import { searchTopics } from "./search";
import { LessonActions, LessonNote, LessonProgressNote, TopicLink, TopicNavProvider, TopicPage, topicTitle } from "./topics";

/** Where help starts for each kind of tab: the topics most people need there. */
const TAB_START: Record<string, string[]> = {
  part_studio: ["guide:basics", "tool:sketch", "tool:extrude", "tool:fillet", "guide:variables"],
  scad: ["tool:openscad", "lesson:customizer", "guide:coming-from-openscad"],
  assembly: ["tool:assembly", "tool:mate"],
  drawing: ["tool:drawing"],
  bom: ["tool:bom"],
};

const TAB_HEADING: Record<string, string> = {
  part_studio: "Help for this Component",
  scad: "Help for this OpenSCAD file",
  assembly: "Help for this assembly",
  drawing: "Help for this drawing",
  bom: "Help for this bill of materials",
};

export interface HelpPanelProps {
  topic: string;
  /** Opens a topic in the panel (pushes the current one on Back). */
  onTopic: (topic: string) => void;
  /** Goes back one topic; null at the first. */
  onBack: (() => void) | null;
  /** The open tab's kind, for "Help for this tab". */
  tabKind?: string;
  /** Starts a lesson in a new document. */
  startLesson: (l: Lesson) => void;
  /** Runs a lesson's checklist over this document. */
  startHere: (l: Lesson) => void;
  lessonNote: (l: Lesson) => string | null;
}

export function HelpPanel({ topic, onTopic, onBack, tabKind, startLesson, startHere, lessonNote }: HelpPanelProps) {
  // Lesson and guide text in the interface language, fetched when this opens.
  useLearnText();
  const [q, setQ] = useState("");
  const tools = useMemo(() => catalog(), []);
  const results = useMemo(() => searchTopics(q, tools), [q, tools]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const parsed = parseTopic(topic);
  const back = onBack
    ? () => {
        onBack();
        bodyRef.current?.scrollTo({ top: 0 });
      }
    : null;
  const nav = useMemo(
    () => ({
      open: (t: string) => {
        setQ("");
        onTopic(t);
        // A new topic starts at its top.
        bodyRef.current?.scrollTo({ top: 0 });
      },
      startLesson,
      startHere,
      lessonNote,
    }),
    [onTopic, startLesson, startHere, lessonNote],
  );

  return (
    <TopicNavProvider value={nav}>
      <div className="sh-help">
        <div className="sh-help-bar">
          {back && <IconButton label="Back" icon={ArrowLeft} size={28} shortcut="Alt+ArrowLeft" onClick={back} />}
          <Input
            className="sh-help-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={phrase("Search help")}
            aria-label={phrase("Search help")}
            prefix={<Icon icon={Search} size={16} />}
            onKeyDown={(e) => {
              if (e.key === "Escape" && q) {
                // Clear the search first; the next Esc closes the panel.
                e.preventDefault();
                e.stopPropagation();
                setQ("");
              } else if (e.key === "Enter" && results[0]) nav.open(results[0].topic);
            }}
          />
        </div>
        <div
          className="sh-help-body"
          ref={bodyRef}
          onKeyDown={(e) => {
            if (e.altKey && e.key === "ArrowLeft" && back) {
              e.preventDefault();
              back();
            }
          }}
        >
          {q ? (
            <ul className="sh-help-list" aria-label={phrase("Search results")}>
              {results.map((r) => (
                <li key={r.topic}>
                  <TopicLink topic={r.topic} className="sh-help-row">
                    <span className="sh-help-row-title">{phrase(r.title)}</span>
                    <span className="sh-help-row-sub">{r.sub}</span>
                  </TopicLink>
                </li>
              ))}
              {!results.length && <li className="sh-help-none">Nothing matches “{q.trim()}”. Try a tool's name, like “fillet”.</li>}
            </ul>
          ) : parsed ? (
            <TopicPage kind={parsed.kind} id={parsed.id} />
          ) : (
            <HelpHome tabKind={tabKind} lessonNote={lessonNote} />
          )}
        </div>
      </div>
    </TopicNavProvider>
  );
}

function HelpHome({ tabKind, lessonNote }: { tabKind?: string; lessonNote: (l: Lesson) => string | null }) {
  const start = TAB_START[tabKind ?? ""] ?? TAB_START.part_studio;
  const assistantBlocked = commandBlockedReason("panel.assistant", "Open a Component tab to use the assistant");
  return (
    <div className="sh-help-home">
      <section aria-labelledby="sh-help-tab">
        <h2 id="sh-help-tab">{TAB_HEADING[tabKind ?? ""] ?? "Help for this tab"}</h2>
        <ul className="sh-help-list">
          {start.map((t) => {
            const p = parseTopic(t);
            if (!p) return null;
            const glyph = p.kind === "tool" ? (featureKindIcon(p.id) ?? CircleHelp) : p.kind === "lesson" ? GraduationCap : BookOpen;
            return (
              <li key={t}>
                <TopicLink topic={t} className="sh-help-row sh-help-row--icon">
                  <Icon icon={glyph} size={16} className="sh-help-row-icon" />
                  <span className="sh-help-row-title">{topicTitle(p.kind, p.id)}</span>
                </TopicLink>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-labelledby="sh-help-ask" className="sh-help-ask">
        <h2 id="sh-help-ask">{phrase("Ask the assistant")}</h2>
        <p>{phrase("Describe what you want in words. It sees your model and selection, and its changes are steps you can undo.")}</p>
        <span className="sh-help-actions">
          <Button variant="secondary" size="sm" icon={Sparkles} {...disabledOf({ disabled: !!assistantBlocked, disabledReason: assistantBlocked ?? undefined })} onClick={() => runCommand("panel.assistant")}>
            {phrase("Open the assistant")}
          </Button>
          <TopicLink topic="guide:assistant">{phrase("How it works")}</TopicLink>
        </span>
      </section>
      <section aria-labelledby="sh-help-lessons">
        <h2 id="sh-help-lessons">{phrase("Interactive lessons")}</h2>
        <ul className="sh-help-lessons">
          {LESSON_INDEX.map((l) => (
            <li key={l.id} className="sh-help-lesson">
              <TopicLink topic={`lesson:${l.id}`} className="sh-help-lesson-title">
                {phrase(l.title)}
              </TopicLink>
              <span className="sh-help-row-sub">
                {tn("learn.stepsMinutes", l.stepCount, { minutes: l.minutes })}
              </span>
              <LessonProgressNote lesson={l} />
              {lessonNote(l) && <LessonNote text={lessonNote(l)!} />}
              <LessonActions lesson={l} size="sm" />
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="sh-help-more" className="sh-help-more">
        <h2 id="sh-help-more">{phrase("More")}</h2>
        <span className="sh-help-actions">
          <Button variant="ghost" size="sm" icon={Keyboard} shortcut="?" onClick={() => runCommand("app.shortcuts")}>
            {phrase("Keyboard shortcuts")}
          </Button>
          <Button variant="ghost" size="sm" icon={Search} shortcut="Mod+K" onClick={() => runCommand("app.palette")}>
            {phrase("Find a command")}
          </Button>
        </span>
      </section>
    </div>
  );
}

export default HelpPanel;
