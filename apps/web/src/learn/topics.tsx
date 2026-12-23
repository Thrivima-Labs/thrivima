/**
 * Help topics as pages (plan M3 task 9): a tool, a tab, a guide or a lesson.
 * The Learn page and the Help panel in a document both draw them; links
 * between topics stay where they are (Learn moves its route, the panel its
 * own history) through TopicNav. `cmd:<id>` links run a registered command
 * (C4), so a guide can say "open Versions & history" and mean it.
 *
 * Lazy: Learn and the Help panel load it on first use.
 */
import { phrase, t, useI18n, useLearnText } from "../i18n";
import { CirclePlay, LocateFixed, TriangleAlert } from "lucide-react";
import { createContext, Fragment, type MouseEvent, type ReactNode, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { type FeatureDef, featureDef, type ParamSpec } from "../partstudio/catalog";
import { Badge, Button, effectiveShortcut, Icon, type IconComponent, Kbd, ProgressBar, runCommand, Tooltip, usePhone } from "../ui";
import { BooleanUnion, elementKindIcon, Extrude, LinearPattern, OpenScadFeature, ReferencePlane, SheetMetalBase, Sketch, SurfaceExtrude } from "../ui/icons/cad/core";
import { commandBlockedReason } from "./commandReady";
import { type Lesson as FullLesson, type LessonMeta as Lesson, TOOL_NOTES } from "./content";
import { LESSON_INDEX, lessonMeta } from "./lessons/index";
import { loadLesson } from "./lessons/load";
import { TRACKS } from "./lessons/types";
import { ALL_GUIDES as GUIDES, guideBody } from "./guides/index";
import { tabTopicFor } from "./tabTopics";
import { helpHash } from "./help";
import { lessonProgress, progressLabel, subscribeProgress } from "./progress";

// ---------------------------------------------------------------- navigation

export interface TopicNav {
  /** Opens a topic here: Learn's route, or the panel's history. */
  open: (topic: string) => void;
  /** Starts a lesson; null when lessons can't start from here. */
  startLesson: ((l: Lesson) => void) | null;
  /** A caution for a lesson in this mode (local mode can't build Component geometry), or null. */
  lessonNote: (l: Lesson) => string | null;
  /** In a document the panel can also run a lesson over the open document. */
  startHere?: (l: Lesson) => void;
}

const NavContext = createContext<TopicNav>({ open: () => {}, startLesson: null, lessonNote: () => null });
export const TopicNavProvider = NavContext.Provider;
export const useTopicNav = () => useContext(NavContext);

/** A link to a topic: a real link to Learn (middle-click opens it in a new tab); a plain click stays here. */
export function TopicLink({ topic, children, className = "link", current }: { topic: string; children: ReactNode; className?: string; current?: boolean }) {
  const nav = useTopicNav();
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    nav.open(topic);
  };
  return (
    <a className={className} href={helpHash(topic)} onClick={onClick} aria-current={current ? "page" : undefined}>
      {children}
    </a>
  );
}

/** A link that runs a command; when it can't run now it says why instead. */
function CommandLink({ id, children }: { id: string; children: ReactNode }) {
  const blocked = commandBlockedReason(id, "Not available on this page");
  if (blocked) {
    return (
      <Tooltip content={blocked}>
        <span className="sh-cmd-link is-off" tabIndex={0}>
          {children}
        </span>
      </Tooltip>
    );
  }
  return (
    <button type="button" className="sh-cmd-link" onClick={() => runCommand(id)}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- markdown

/** Minimal, safe markdown: paragraphs, lists, tables, **bold**, `code`, *em*, [links](topic), ```code blocks```. */
export function Md({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((b, i) => {
        if (b.startsWith("```")) return <pre key={i} className="code"><code>{b.replace(/^```\w*\n?|```$/g, "")}</code></pre>;
        const lines = b.split("\n");
        if (lines.every((l) => l.startsWith("- "))) return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>;
        if (lines[0].startsWith("|")) {
          const rows = lines.filter((l) => !/^\|[-\s|]+\|$/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
          return (
            <table key={i} className="md-table">
              <thead><tr>{rows[0].map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
              <tbody>{rows.slice(1).map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
            </table>
          );
        }
        return <p key={i}>{inline(b)}</p>;
      })}
    </>
  );
}

/** What a markdown link points at: a help topic, a command, or nothing we follow (the app is air-gapped). */
export function linkTarget(href: string): { kind: "topic"; topic: string } | { kind: "command"; id: string } | null {
  if (/^(tool|guide|lesson):[\w-]+$/.test(href)) return { kind: "topic", topic: href };
  const m = /^cmd:([\w.-]+)$/.exec(href);
  return m ? { kind: "command", id: m[1] } : null;
}

export function inline(s: string): ReactNode {
  const parts = s.split(/(\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((p, i) => {
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(p);
    if (link) {
      const to = linkTarget(link[2]);
      if (to?.kind === "topic") return <TopicLink key={i} topic={to.topic}>{link[1]}</TopicLink>;
      if (to?.kind === "command") return <CommandLink key={i} id={to.id}>{link[1]}</CommandLink>;
      return <Fragment key={i}>{link[1]}</Fragment>;
    }
    if (p.startsWith("**")) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith("`")) return <code key={i}>{p.slice(1, -1)}</code>;
    if (p.startsWith("*") && p.length > 2) return <em key={i}>{p.slice(1, -1)}</em>;
    return <Fragment key={i}>{p}</Fragment>;
  });
}

// ---------------------------------------------------------------- glyphs

const CATEGORY_ICON: Record<string, IconComponent> = {
  Sketch,
  Solid: Extrude,
  Pattern: LinearPattern,
  Body: BooleanUnion,
  Reference: ReferencePlane,
  Code: OpenScadFeature,
  "Sheet metal": SheetMetalBase,
  Surface: SurfaceExtrude,
};

/** The glyph of a tool category in Learn's navigation. */
export const categoryIcon = (category: string): IconComponent | undefined => CATEGORY_ICON[category];

// ---------------------------------------------------------------- pages

/** Title of a topic for links and history ("Hole", "Coming from Fusion"). */
export function topicTitle(kind: string, id: string): string {
  if (kind === "guide") return GUIDES.find((g) => g.id === id)?.title ?? id;
  if (kind === "lesson") return lessonMeta(id)?.title ?? id;
  return featureDef(id)?.label ?? tabTopicFor(id)?.title ?? id;
}

export function TopicPage({ kind, id }: { kind: "tool" | "guide" | "lesson"; id: string }) {
  if (kind === "guide") return <GuidePage key={id} id={id} />;
  if (kind === "lesson") return <LessonPage key={id} id={id} />;
  return <ToolPage key={id} kind={id} />;
}

function NotFoundTopic({ what }: { what: string }) {
  const nav = useTopicNav();
  return (
    <article className="doc">
      <h1>{t("learn.notFound", { what: phrase(what) })}</h1>
      <p className="lead">{phrase("This page may have moved. Search above, or go back to the start.")}</p>
      <Button variant="secondary" onClick={() => nav.open("")}>
        {phrase("Help home")}
      </Button>
    </article>
  );
}

export function ToolPage({ kind }: { kind: string }) {
  // Lesson and guide text in the interface language, fetched when this opens.
  useLearnText();
  const phone = usePhone();
  const def = featureDef(kind);
  if (!def) return <TabTopicPage id={kind} />;
  const notes = TOOL_NOTES[kind];
  const toolKey = effectiveShortcut(`feature.${kind}`, def.shortcut);
  return (
    <article className="doc">
      <p className="sh-topic-kicker">
        <Icon icon={categoryIcon(def.category) ?? Sketch} size={16} />
        {def.category}
      </p>
      <h1>{phrase(def.label)}</h1>
      <p className="lead">{phrase(def.summary)}</p>
      {toolKey && !phone && (
        <p>
          {phrase("Shortcut:")} <Kbd shortcut={toolKey} />
        </p>
      )}
      <ToolLessons kind={kind} />
      {notes && (
        <>
          <h2>{phrase("How to use it")}</h2>
          <ol>{notes.steps.map((s, i) => <li key={i}>{inline(s)}</li>)}</ol>
          <h2>{phrase("Tips")}</h2>
          <ul>{notes.tips.map((s, i) => <li key={i}>{inline(s)}</li>)}</ul>
        </>
      )}
      <h2>{phrase("Options")}</h2>
      <div className="sh-topic-table">
        <table className="md-table">
          <thead><tr><th>{phrase("Option")}</th><th>{phrase("Type")}</th><th>{phrase("Default")}</th><th>{phrase("Notes")}</th></tr></thead>
          <tbody>
            {def.params.filter((p) => p.kind.type !== "data").map((p) => (
              <tr key={p.key}>
                <td>{phrase(p.label)}</td>
                <td className="muted">{optionType(p)}</td>
                <td className="small">{optionDefault(p)}</td>
                <td className="muted small">{p.help ?? ""}{visibleWhen(p, def)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {notes?.scad && (
        <>
          <h2>{phrase("Script equivalent")}</h2>
          <pre className="code"><code>{notes.scad}</code></pre>
        </>
      )}
    </article>
  );
}

/** Help for a tab's own tools (OpenSCAD file, Assembly, Drawing, BOM), which the feature catalogue doesn't list. */
function TabTopicPage({ id }: { id: string }) {
  const t = tabTopicFor(id);
  if (!t) return <NotFoundTopic what="Tool" />;
  return (
    <article className="doc">
      <p className="sh-topic-kicker">
        <Icon icon={elementKindIcon(t.element)} size={16} />
        {t.kicker}
      </p>
      <h1>{phrase(t.title)}</h1>
      <p className="lead">{phrase(t.summary)}</p>
      <h2>{phrase("How to use it")}</h2>
      <ol>{t.steps.map((s, i) => <li key={i}>{inline(s)}</li>)}</ol>
      {t.tips.length > 0 && (
        <>
          <h2>{phrase("Tips")}</h2>
          <ul>{t.tips.map((s, i) => <li key={i}>{inline(s)}</li>)}</ul>
        </>
      )}
    </article>
  );
}

/** What kind of value an option takes, in words ("Choice: Blind, Through all"). */
function optionType(p: ParamSpec): string {
  switch (p.kind.type) {
    case "refs":
      return `Selection of ${p.kind.select.replace(/_/g, " ")}`;
    case "choice":
      return p.kind.options.map((o) => o[1]).join(" / ");
    case "length":
      return "Length";
    case "angle":
      return "Angle";
    case "count":
      return "Count";
    case "bool":
      return "On or off";
    case "text":
      return "Text";
    default:
      return "Number";
  }
}

/** The default as people read it: an option's label, never its internal value ("Through all", not "through_all"). */
function optionDefault(p: ParamSpec): string {
  const d = p.default;
  if (d.t === "choice" && p.kind.type === "choice") return p.kind.options.find((o) => o[0] === d.v)?.[1] ?? humanize(d.v);
  if (d.t === "bool") return d.v ? "On" : "Off";
  if (d.t === "refs") return d.v.length ? `${d.v.length} selected` : "None";
  if (d.t === "json") return "";
  return d.v;
}

/** "(when End type is Up to face)": the other option's label and its values' labels. */
function visibleWhen(p: ParamSpec, def: FeatureDef): string {
  if (!p.visible_when) return "";
  const [key, values] = p.visible_when;
  const other = def.params.find((x) => x.key === key);
  const labelOf = (v: string) => (other?.kind.type === "choice" ? (other.kind.options.find((o) => o[0] === v)?.[1] ?? humanize(v)) : humanize(v));
  return ` (when ${other?.label ?? humanize(key)} is ${values.map(labelOf).join(" or ")})`;
}

const humanize = (v: string) => {
  const s = v.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * The basics guide on a touch screen: its lines on the mouse and on Ctrl K are for a desktop. They are found by the
 * command and the key they name, which no translation changes, and one line on fingers takes their place.
 */
export function touchGuide(body: string): string {
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.includes("(cmd:app.preferences)"));
  if (at < 0) return body;
  lines[at] = `- ${phrase("Drag with one finger to turn the design, with two to move it, and pinch to zoom.")}`;
  return lines.filter((l) => !/\*\*Ctrl.?\+?.?K\*\*/.test(l)).join("\n");
}

export function GuidePage({ id }: { id: string }) {
  const phone = usePhone();
  const { language } = useI18n();
  useLearnText();
  const g = GUIDES.find((x) => x.id === id);
  const [text, setText] = useState<string | null>(g?.body ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (!g) {
      setText(null);
      return;
    }
    if (g.body) {
      setText(phrase(g.body));
      return;
    }
    let live = true;
    setText(null);
    guideBody(g.id).then(
      (t) => live && setText(t),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
    // A new language fetches the guide in it (guideBody falls back to English).
  }, [g, language]);
  if (!g) return <NotFoundTopic what="Guide" />;
  return (
    <article className="doc">
      <p className="sh-topic-kicker">
        {g.track ? `${phrase(TRACKS.find((t) => t.id === g.track)?.title ?? "")} · ` : ""}
        {t("learn.minRead", { minutes: g.minutes })}
      </p>
      <h1>{phrase(g.title)}</h1>
      {text != null ? (
        <Md text={phone && id === "basics" ? touchGuide(text) : text} />
      ) : failed ? (
        <p className="muted">{phrase("This guide didn't load. Check your connection and open it again.")}</p>
      ) : (
        <p className="muted">{phrase("Loading the guide…")}</p>
      )}
      {g.sources?.length ? (
        <>
          <h2>{phrase("Sources")}</h2>
          <ul className="sh-guide-sources">
            {g.sources.map((src) => (
              <li key={src.url}>
                <a href={src.url} target="_blank" rel="noopener noreferrer">
                  {phrase(src.title)}
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </article>
  );
}

/** Re-renders when lesson progress changes. */
export function useLessonProgress(id: string) {
  useSyncExternalStore(subscribeProgress, () => JSON.stringify(lessonProgress(id)));
  return lessonProgress(id);
}

/** "Completed" or "2 of 5 steps" with a bar; nothing before the first tick. */
export function LessonProgressNote({ lesson }: { lesson: Lesson }) {
  const p = useLessonProgress(lesson.id);
  const label = progressLabel(p);
  if (!p || !label) return null;
  if (p.completed != null) {
    return (
      <Badge tone="success" variant="soft" className="sh-lesson-badge">
        {label}
      </Badge>
    );
  }
  return (
    <span className="sh-lesson-progress">
      <ProgressBar value={p.done} max={p.total} size={4} tone="accent" label={`${lesson.title} progress`} />
      <span className="sh-lesson-progress-label">{label}</span>
    </span>
  );
}

/** A caution about a lesson in this mode, in the warning tone with its glyph (never colour alone). */
export function LessonNote({ text }: { text: string }) {
  return (
    <p className="sh-topic-note">
      <Icon icon={TriangleAlert} size={16} />
      <span>{phrase(text)}</span>
    </p>
  );
}

/** Start buttons for a lesson: in a new document, and over this one from the Help panel. */
export function LessonActions({ lesson, size = "md" }: { lesson: Lesson; size?: "sm" | "md" }) {
  const nav = useTopicNav();
  return (
    <span className="sh-lesson-actions">
      {nav.startLesson && (
        <Button variant="primary" size={size} icon={CirclePlay} onClick={() => nav.startLesson?.(lesson)}>
          {phrase("Start lesson")}
        </Button>
      )}
      {nav.startHere && (
        <Button variant="secondary" size={size} onClick={() => nav.startHere?.(lesson)}>
          {phrase("Follow here")}
        </Button>
      )}
    </span>
  );
}

export function LessonPage({ id }: { id: string }) {
  // Lesson and guide text in the interface language, fetched when this opens.
  useLearnText();
  const nav = useTopicNav();
  const l = lessonMeta(id);
  // The steps load with the lesson's track (learn/lessons/load.ts).
  const [full, setFull] = useState<FullLesson | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFull(null);
    setFailed(false);
    if (!l) return;
    loadLesson(id).then(
      (x) => {
        if (!live) return;
        if (x) setFull(x);
        else setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [id, l, attempt]);
  if (!l) return <NotFoundTopic what="Lesson" />;
  const note = nav.lessonNote(l);
  const track = TRACKS.find((t) => t.id === l.track);
  const before = (l.prerequisites ?? []).map((p) => lessonMeta(p)).filter((x): x is Lesson => !!x);
  return (
    <article className="doc">
      <p className="sh-topic-kicker">
        {t("learn.kicker", { track: phrase(track?.title ?? "Lesson"), level: l.level, minutes: l.minutes })}
      </p>
      <h1>{phrase(l.title)}</h1>
      <p className="lead">{phrase(l.summary)}</p>
      <LessonProgressNote lesson={l} />
      {before.length > 0 && (
        <p className="muted small">
          {phrase("Good to do first:")}{" "}
          {before.map((p, i) => (
            <Fragment key={p.id}>
              {i > 0 && ", "}
              <TopicLink topic={`lesson:${p.id}`}>{phrase(p.title)}</TopicLink>
            </Fragment>
          ))}
        </p>
      )}
      {failed ? (
        <div role="alert">
          <p className="muted">This lesson&apos;s steps didn&apos;t load. Check your connection and try again.</p>
          <Button variant="secondary" size="sm" onClick={() => setAttempt((a) => a + 1)}>
            {phrase("Try again")}
          </Button>
        </div>
      ) : full ? (
        <ol>
          {full.steps.map((s, i) => (
            <li key={i}>
              <strong>{phrase(s.title)}</strong>: {phrase(s.hint)}
              {s.body && <span className="muted"> {phrase(s.body)}</span>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{phrase("Loading steps…")}</p>
      )}
      {note && <LessonNote text={note} />}
      <LessonActions lesson={l} />
      <p className="sh-topic-aside">
        <Icon icon={LocateFixed} size={16} />
        <span>
          {/* One message per language, bold marked in it, so the word order is the language's own. */}
          {inline(t("learn.threeWays"))}
          {nav.startHere && nav.startLesson ? ` ${t("learn.startOrFollow")}` : ""}
        </span>
      </p>
    </article>
  );
}

/** "Guided lessons" on a tool's page: the lessons that teach it, with their start buttons. */
function ToolLessons({ kind }: { kind: string }) {
  const list = lessonsForTool(kind);
  if (!list.length) return null;
  return (
    <>
      <h2>{phrase("Guided lessons")}</h2>
      <ul className="sh-tool-lessons">
        {list.map((l) => (
          <li key={l.id}>
            <TopicLink topic={`lesson:${l.id}`}>{phrase(l.title)}</TopicLink> <span className="muted small">· {t("learn.levelMinutes", { level: l.level, minutes: l.minutes })}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Guided lessons that teach a tool, for its reference page. */
export function lessonsForTool(kind: string): Lesson[] {
  return LESSON_INDEX.filter((l) => l.tools?.includes(kind));
}
