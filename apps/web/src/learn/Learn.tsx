/**
 * The Learn page (S4, plan M3 task 9): guides, interactive lessons and a
 * page for every tool, inside the same shell as the dashboard. Loaded lazily,
 * on the first visit to #/learn.
 *
 * Every row is a real link, so the keyboard, middle-click and the browser's
 * back button work; a new topic starts scrolled to its top.
 */
import { phrase, t as tr, tn, useLearnText } from "../i18n";
import { BookOpen, ChevronDown, ChevronLeft, CircleHelp, GraduationCap, House, Search, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CATEGORY_ORDER, catalog } from "../partstudio/catalog";
import { useGuestKernel, useGuestSession } from "../shell/guest";
import { Badge, EmptyState, Icon, Input, Kbd, ProgressBar, usePhone } from "../ui";
import { elementKindIcon, featureKindIcon } from "../ui/icons/cad/core";
import { type LessonMeta as Lesson, PATHWAYS } from "./content";
import { ALL_GUIDES as GUIDES, TRACK_GUIDES } from "./guides/index";
import { trackLessons } from "./lessons/index";
import { TRACKS } from "./lessons/types";
import { lessonProgress, subscribeProgress } from "./progress";
import { TAB_TOPICS } from "./tabTopics";
import { parseTopic } from "./help";
import { searchTopics } from "./search";
import { categoryIcon, LessonActions, LessonNote, LessonProgressNote, TopicLink, TopicNavProvider, TopicPage, topicTitle } from "./topics";

export interface LearnPageProps {
  topic?: string;
  go: (p: string) => void;
  onStartLesson: (l: Lesson) => void;
  /** A caution for a lesson in this mode (local mode can't build Component geometry), or null. */
  lessonNote?: (l: Lesson) => string | null;
}

const noNote = () => null;

export function LearnPage({ topic, go, onStartLesson, lessonNote: noteFor = noNote }: LearnPageProps) {
  const phone = usePhone();
  // A guest is on a server: "without a Thrivima server" was untrue there. Some servers build a guest's solids too.
  const guest = useGuestSession();
  const solids = useGuestKernel(guest);
  const lessonNote = useMemo(() => (solids ? noNote : guest ? (l: Lesson) => (noteFor(l) ? "Sign in to see the finished shape in this lesson." : null) : noteFor), [solids, guest, noteFor]);
  // Lesson and guide text in the interface language, fetched when this opens.
  useLearnText();
  const [q, setQ] = useState("");
  const tools = catalog();
  const parsed = parseTopic(topic);
  const results = useMemo(() => searchTopics(q, tools), [q, tools]);
  const byCategory = useMemo(() => {
    const groups = new Map<string, typeof tools>();
    for (const t of tools) groups.set(t.category, [...(groups.get(t.category) ?? []), t]);
    const rank = (c: string) => CATEGORY_ORDER.indexOf(c) + 1 || 99;
    return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
  }, [tools]);

  // A new topic starts at its top, not where the last one was scrolled to.
  const rootRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    // A phone scrolls the whole page, list and topic together.
    rootRef.current?.scrollTo({ top: 0 });
    if (phone) return;
    // A topic opened from a link shows its row in the navigation, however far down the list it is.
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [topic, phone]);
  // The window title says where you are (AX-11).
  const title = parsed ? topicTitle(parsed.kind, parsed.id) : null;
  useEffect(() => {
    document.title = [title, "Learn", "Thrivima"].filter(Boolean).join(" – ");
    return () => {
      document.title = "Thrivima";
    };
  }, [title]);

  const nav = useMemo(
    () => ({
      open: (t: string) => {
        setQ("");
        go(t ? `learn/${t}` : "learn");
      },
      startLesson: onStartLesson,
      lessonNote,
    }),
    [go, onStartLesson, lessonNote],
  );
  const row = (t: string) => `list-row sh-learn-tool${topic === t ? " is-selected" : ""}`;

  return (
    <TopicNavProvider value={nav}>
      <div className="learn" ref={rootRef}>
        <nav className="learn-nav" aria-label={phrase("Learn")} ref={navRef}>
          {(!phone || parsed) && <a
            className="sh-learn-navrow"
            href="#/learn"
            aria-current={!parsed ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              nav.open("");
            }}
          >
            <Icon icon={phone ? ChevronLeft : House} size={phone ? 20 : 16} className="sh-learn-navicon" />
            <span>{phrase("Learn home")}</span>
          </a>}
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={phrase("Search tools and guides")}
            aria-label={phrase("Search learning content")}
            prefix={<Icon icon={Search} size={16} />}
            onKeyDown={(e) => {
              if (e.key === "Escape" && q) {
                e.stopPropagation();
                setQ("");
              } else if (e.key === "Enter" && results[0]) nav.open(results[0].topic);
            }}
          />
          {q ? (
            <ul className="sh-learn-list" aria-label={phrase("Search results")}>
              {results.map((r) => (
                <li key={r.topic}>
                  <TopicLink topic={r.topic} className="list-row sh-learn-hit">
                    <span className="sh-learn-hit-title">{phrase(r.title)}</span>
                    <span className="sh-learn-hit-sub">{r.sub}</span>
                  </TopicLink>
                </li>
              ))}
              {!results.length && <li className="sh-learn-none">Nothing matches “{q.trim()}”.</li>}
            </ul>
          ) : (
            <AllTopics folded={phone} topic={topic}>
              <h2 className="sh-learn-navtitle">
                <Icon icon={BookOpen} size={16} className="sh-learn-navicon" />
                {phrase("Guides")}
              </h2>
              <ul className="sh-learn-list">
                {GUIDES.map((g) => (
                  <li key={g.id}>
                    <TopicLink topic={`guide:${g.id}`} className={row(`guide:${g.id}`)} current={topic === `guide:${g.id}`}>
                      {phrase(g.title)}
                    </TopicLink>
                  </li>
                ))}
              </ul>
              {byCategory.map(([category, list]) => (
                <section key={category} aria-label={category}>
                  <h2 className="sh-learn-navtitle">
                    <Icon icon={categoryIcon(category) ?? CircleHelp} size={16} className="sh-learn-navicon" />
                    {category}
                  </h2>
                  <ul className="sh-learn-list">
                    {list.map((t) => (
                      <li key={t.kind}>
                        <TopicLink topic={`tool:${t.kind}`} className={row(`tool:${t.kind}`)} current={topic === `tool:${t.kind}`}>
                          <Icon icon={featureKindIcon(t.kind) ?? CircleHelp} size={16} className="sh-learn-navicon" />
                          {phrase(t.label)}
                        </TopicLink>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <h2 className="sh-learn-navtitle">
                <Icon icon={elementKindIcon("assembly")} size={16} className="sh-learn-navicon" />
                {phrase("Other tabs")}
              </h2>
              <ul className="sh-learn-list">
                {Object.entries(TAB_TOPICS)
                  .filter(([id]) => id !== "mate")
                  .map(([id, t]) => (
                    <li key={id}>
                      <TopicLink topic={`tool:${id}`} className={row(`tool:${id}`)} current={topic === `tool:${id}`}>
                        <Icon icon={elementKindIcon(t.element)} size={16} className="sh-learn-navicon" />
                        {phrase(t.title)}
                      </TopicLink>
                    </li>
                  ))}
              </ul>
            </AllTopics>
          )}
        </nav>
        <main className="learn-main" ref={mainRef} tabIndex={-1} data-sh-main="">
          {parsed ? (
            <TopicPage kind={parsed.kind} id={parsed.id} />
          ) : topic ? (
            <EmptyState icon={CircleHelp} title={phrase("This help page doesn't exist")} description={phone ? "It may have moved. Search above, or start from Learn home." : "It may have moved. Search on the left, or start from Learn home."} primary={{ label: "Learn home", onClick: () => nav.open("") }} />
          ) : (
            <LearnHome lessonNote={lessonNote} />
          )}
        </main>
      </div>
    </TopicNavProvider>
  );
}

/**
 * The list of every guide and tool: beside the page on a desktop, behind one button on a phone, where it stood over the
 * first 40% of the screen with a scroll of its own. A new topic folds it again.
 */
function AllTopics({ folded, topic, children }: { folded: boolean; topic?: string; children: ReactNode }) {
  if (!folded) return <>{children}</>;
  return (
    <details key={topic ?? ""} className="sh-learn-all">
      <summary>
        <span>{phrase("All guides and tools")}</span>
        <Icon icon={ChevronDown} size={20} />
      </summary>
      {children}
    </details>
  );
}

function LearnHome({ lessonNote }: { lessonNote: (l: Lesson) => string | null }) {
  const phone = usePhone();
  return (
    <>
      <h1>{phrase("Learn Thrivima")}</h1>
      <p className="lead">{phrase(phone ? "Short lessons with the real tools. Thrivima can show you each step, or you can try it yourself." : "Guided lessons on the real tools, short guides, and a page for every tool. In a lesson, Show me builds each step for you, Step by step goes at your pace, and Let me try checks your own work.")}</p>
      <Tracks lessonNote={lessonNote} />
      <h2>{phrase("Pathways")}</h2>
      <div className="cards">
        {PATHWAYS.map((p) => (
          <article key={p.id} id={`pw-${p.id}`} className="card sh-pathway">
            <h3>{phrase(p.title)}</h3>
            <p className="muted small">{phrase(p.audience)}</p>
            <ol>
              {p.items.map((it) => (
                <li key={`${it.kind}${it.id}`}>
                  <TopicLink topic={`${it.kind}:${it.id}`}>{topicTitle(it.kind, it.id)}</TopicLink>{" "}
                  <span className="muted small">{it.kind === "lesson" ? "· interactive" : it.kind === "tool" ? "· tool" : ""}</span>
                </li>
              ))}
            </ol>
          </article>
        ))}
      </div>
      <h2>{phrase("Guides")}</h2>
      <ul className="sh-learn-guides">
        {GUIDES.map((g) => (
          <li key={g.id}>
            <TopicLink topic={`guide:${g.id}`} className="list-row sh-learn-guide">
              <Icon icon={g.tags.includes("ai") ? Sparkles : BookOpen} size={16} className="sh-learn-navicon" />
              <span className="grow">{phrase(g.title)}</span>
              <span className="muted small">{g.minutes} min</span>
            </TopicLink>
          </li>
        ))}
      </ul>
      <aside className="sh-learn-ask" aria-labelledby="sh-learn-ask-title">
        <Icon icon={Sparkles} size={20} className="sh-learn-ask-icon" />
        <div className="sh-learn-ask-text">
          <h2 id="sh-learn-ask-title">{phrase("Ask the assistant")}</h2>
          <p className="muted">{phrase(phone ? "Open a design and ask in the box at the bottom. It answers questions and makes changes you can undo." : "In a Component, the Assistant on the right-hand rail answers questions about your model and makes changes you can undo.")}</p>
        </div>
        <TopicLink topic="guide:assistant" className="sh-learn-ask-link">
          {phrase("How it works")}
        </TopicLink>
      </aside>
      {!phone && (
        <p className="sh-learn-foot">
          <Icon icon={GraduationCap} size={16} />
          <span>
            {phrase("In a document, press")} <Kbd shortcut="F1" /> {phrase("for help on the tool you're using, beside your work.")}
          </span>
        </p>
      )}
    </>
  );
}

/** Lessons by track: each track's progress, then its lessons in teaching order. */
function Tracks({ lessonNote }: { lessonNote: (l: Lesson) => string | null }) {
  // Progress changes as lessons are done (here, or synced from the account).
  useSyncExternalStore(subscribeProgress, () => JSON.stringify(TRACKS.map((t) => trackLessons(t.id).map((l) => lessonProgress(l.id)?.completed ?? null))));
  return (
    <>
      {TRACKS.map((t) => {
        const list = trackLessons(t.id);
        const guides = TRACK_GUIDES.filter((g) => g.track === t.id);
        if (!list.length && !guides.length) return null;
        const done = list.filter((l) => lessonProgress(l.id)?.completed != null).length;
        const next = list.find((l) => lessonProgress(l.id)?.completed == null);
        return (
          <section key={t.id} className="sh-track" aria-labelledby={`track-${t.id}`}>
            <header className="sh-track-head">
              <span className="sh-track-titles">
                <h2 id={`track-${t.id}`}>{phrase(t.title)}</h2>
                <span className="muted small">{phrase(t.blurb)}</span>
              </span>
              <span className="sh-track-progress">
                {list.length > 0 && <ProgressBar value={done} max={list.length} size={4} tone={done === list.length ? "success" : "accent"} label={`${t.title} progress`} />}
                <span className="muted small">
                  {!list.length ? "" : done === list.length ? phrase("Track complete") : tr("learn.doneOf", { done, total: list.length })}
                  {next && done > 0 ? (
                    <>
                      {" "}
                      · Continue: <TopicLink topic={`lesson:${next.id}`}>{phrase(next.title)}</TopicLink>
                    </>
                  ) : null}
                </span>
              </span>
            </header>
            <div className="cards">
              {list.map((l) => (
                <article key={l.id} className="card sh-lesson-card">
                  <h3>
                    <TopicLink topic={`lesson:${l.id}`} className="sh-card-link">
                      {phrase(l.title)}
                    </TopicLink>
                  </h3>
                  <p className="muted">{phrase(l.summary)}</p>
                  <div className="sh-lesson-foot">
                    <p className="muted small">
                      <Badge variant="soft" size="sm">
                        {phrase("Level")} {l.level}
                      </Badge>{" "}
                      {tn("learn.stepsMinutes", l.stepCount, { minutes: l.minutes })}
                    </p>
                    <LessonProgressNote lesson={l} />
                    {lessonNote(l) && <LessonNote text={lessonNote(l)!} />}
                    <LessonActions lesson={l} />
                  </div>
                </article>
              ))}
            </div>
            {guides.length > 0 && (
              <ul className="sh-learn-guides sh-track-guides" aria-label={`${t.title} guides`}>
                {guides.map((g) => (
                  <li key={g.id}>
                    <TopicLink topic={`guide:${g.id}`} className="list-row sh-learn-guide">
                      <Icon icon={BookOpen} size={16} className="sh-learn-navicon" />
                      <span className="grow">{phrase(g.title)}</span>
                      <span className="muted small">{tr("learn.minRead", { minutes: g.minutes })}</span>
                    </TopicLink>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

// The lazy route imports the default export.
export default LearnPage;
