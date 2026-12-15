/**
 * A lesson over its document: the steps, what each is for, the coach mark on
 * the control a step needs, and three ways through (learn/lessons):
 *
 * - Show me: each step is done for the learner, one after another, with time
 *   to read what it was for. Pause any time.
 * - Step by step: the arrow does the next step.
 * - Let me try: the learner does each step; it ticks off when the document
 *   shows it. "Do it for me" does a step they are stuck on, "Check my work"
 *   says what is still missing.
 *
 * Steps tick off by watching the live document and the app's commands
 * (coach.ts), whoever did them, so the learner can switch ways mid-lesson.
 * Each tick is saved with the run (a reload keeps it) and in the account's
 * lesson progress, which Learn shows. Demos (learn/guided/demo.ts) load with
 * the first one, not with the page.
 */
import { phrase, useLearnText } from "../i18n";
import { ArrowRight, BookOpen, Check, ChevronDown, ChevronUp, CircleCheck, Hand, LocateFixed, Mic, Pause, Play, RotateCw, SearchCheck, Sparkles, Volume2, VolumeX, Wand2, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { hasServerEleven, loadVoiceSettings, probeServerGemini, subscribeServerGemini } from "../ai/voice/voiceSettings";
import { loadNarrate, narration, saveNarrate, useNarration } from "./narrate";
import { captureActiveThumbnail } from "../shell/thumbnails";
import { activeStudio } from "../ai/activeStudio";
import type { DocSession } from "../doc/session";
import { Button, type DockStore, IconButton, PHONE_QUERY, ProgressBar, registry, runCommand, Segmented, Spinner, useDockStore } from "../ui";
import { railPanel, railStandIn } from "../shell/phone/railStandIn";
import { advance, type CoachTarget, findFirstTarget, findTarget, type LessonUi, nameMatches } from "./coach";
import { CoachMark } from "./CoachMark";
import { commandReady } from "./commandReady";
import type { Lesson, LessonMeta, LessonStep } from "./content";
import { type LessonMode, runMode, runRead, runReached, runSetUp, saveRunMode, saveRunRead, saveRunReached, saveRunSetUp } from "./lessonRun";
import { nextLesson } from "./lessons/index";
import { recordProgress } from "./progress";
import { feats } from "./lessons/checks";
import type { TutorHost, TutorSession } from "./tutor/tutorSession";

// The voice tutor (Gemini Live) loads when a learner picks it, not with the document.
const TutorStrip = lazy(() => import("./tutor/TutorStrip").then((m) => ({ default: m.TutorStrip })));
/** In tutor mode, how long without progress before the tutor is told the learner may be stuck. */
const IDLE_MS = 45000;

/** A still of the 3D view as JPEG base64, small enough to send every few steps. */
export async function viewJpeg(): Promise<string | null> {
  const blob = await captureActiveThumbnail({ w: 640, h: 400 });
  if (!blob) return null;
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext("2d")?.drawImage(bmp, 0, 0);
    return c.toDataURL("image/jpeg", 0.75).split(",")[1] ?? null;
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}

/** Steps that read the screen are checked this often, besides on every document or command change. */
const POLL_MS = 400;
const COALESCE_MS = 150;
/** In Show me, how long a finished step stays on screen before the next one runs. */
const READ_MS = 3200;
/** How long a demo waits for a command to become available (Simulate waits for toolpaths, which can take a minute). */
const COMMAND_WAIT_MS = 120000;
/** In Show me, how long a step that is only an idea to take in stays up. */
const IDEA_MS = 6000;

const ui: LessonUi = {
  commandEnabled: commandReady,
  visible: (t) => !!findTarget(t),
};

const MODES: { value: LessonMode; label: string }[] = [
  { value: "watch", label: "Show me" },
  { value: "step", label: "Step by step" },
  { value: "try", label: "Let me try" },
];
const TUTOR_MODE = { value: "tutor" as LessonMode, label: "Tutor" };

export interface LessonOverlayProps {
  lesson: Lesson;
  session: DocSession;
  /** The document the run belongs to; its ticks are kept under it. */
  docId: string;
  onClose: () => void;
  /** Starts another lesson (the next in the track) in a new document. */
  onNext?: (l: LessonMeta) => void;
}

/** The lesson's tab in the document: the first of the lesson's kind. */
function lessonTab(session: DocSession, lesson: Lesson): string {
  const doc = session.doc();
  return Object.values(doc.tabs).find((t) => t.kind.type === lesson.tab)?.id ?? Object.keys(doc.tabs)[0];
}

/**
 * Presses a control as a user does. Some controls act on the press itself (tabs select on mouse-down,
 * menus open on pointer-down), and an element's click() sends only the click.
 */
function press(el: HTMLElement): void {
  const opts = { bubbles: true, cancelable: true, button: 0, buttons: 1, view: window };
  if (typeof PointerEvent !== "undefined") el.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mousedown", opts));
  if (typeof PointerEvent !== "undefined") el.dispatchEvent(new PointerEvent("pointerup", { ...opts, buttons: 0, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { ...opts, buttons: 0 }));
  el.click();
}

const onPhone = () => !!window.matchMedia?.(PHONE_QUERY).matches;

/** The panel a rail button target means, on a phone, which has no rail (shell/phone/railStandIn.ts). */
const phonePanel = (t: CoachTarget, dock: DockStore | null) => (dock && onPhone() ? railPanel(t, dock.list(), nameMatches) : null);

/** A step's control on screen; on a phone, what stands in for a rail button while Tools is closed. */
function locate(targets: CoachTarget | readonly CoachTarget[] | undefined, dock: DockStore | null): { el: HTMLElement; target: CoachTarget } | null {
  const found = findFirstTarget(targets);
  if (found || !targets) return found;
  for (const t of Array.isArray(targets) ? targets : [targets as CoachTarget]) {
    const p = phonePanel(t, dock);
    const stand = p && findFirstTarget(railStandIn(p.id));
    if (stand) return stand;
  }
  return null;
}

/** Runs a step's demo on the open document. */
async function runStepDemo(step: LessonStep, session: DocSession, lesson: Lesson, dock: DockStore | null): Promise<void> {
  if (!step.demo?.length) return;
  const [{ runDemo }, { asAgentHost }] = await Promise.all([import("./guided/demo"), import("../ai/agent/host")]);
  const api = activeStudio();
  if (step.demo.some((c) => "tool" in c) && !api) throw new Error("Open the Component first: the step builds there.");
  // A sketch or a feature dialog open in the app would overwrite what the demo does: close them first,
  // keeping the learner's sketch (Finish) and dropping a half-filled dialog (Cancel).
  const finishes = step.demo.some((c) => "command" in c && c.command === "sketch.finish");
  if (!finishes && commandReady("sketch.finish")) runCommand("sketch.finish");
  if (commandReady("dialog.cancel")) runCommand("dialog.cancel");
  await runDemo(step.demo, step.title, {
    host: api ? asAgentHost(api) : (null as never),
    doc: () => session.doc(),
    tab: lessonTab(session, lesson),
    apply: (op, label) => session.apply(op, { label }),
    // A command may come with a tab that is still opening, or once earlier work is done (Simulate
    // after Generate): wait a little for it before saying it can't run.
    command: async (id, args) => {
      const until = Date.now() + COMMAND_WAIT_MS;
      while (!commandReady(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
      return !!runCommand(id, args as never);
    },
    click: (t) => {
      const el = findTarget(t);
      if (el) press(el);
      // A rail button on a phone: the panel opens as its button would open it.
      const p = el ? null : phonePanel(t, dock);
      if (p) dock?.open(p.id);
      return !!el || !!p;
    },
  });
  try {
    await api?.waitIdle();
  } catch {
    /* the model keeps its last rebuild */
  }
  // Frame what was built, as the guest tour does.
  // The command, not the orientation block's button: phones have no such block.
  if (step.demo.some((c) => "tool" in c)) runCommand("view.home");
}

export function LessonOverlay({ lesson, session, docId, onClose, onNext }: LessonOverlayProps) {
  // Lesson and guide text in the interface language, fetched when this opens.
  useLearnText();
  const dock = useDockStore();
  const [tick, setTick] = useState(0);
  // Real document mutations only (never the 400 ms UI poll): resets the tutor's idle/stuck timer.
  const [docRev, setDocRev] = useState(0);
  // Changes come in bursts (a drag, a rebuild): the steps are checked at most once per COALESCE_MS,
  // so a lesson never adds work to a frame the sketch or the viewport needs (PRD 7.1).
  useEffect(() => {
    let t = 0;
    let docChanged = false;
    const bump = () => {
      if (!t) {
        t = window.setTimeout(() => {
          t = 0;
          setTick((n) => n + 1);
          if (docChanged) {
            docChanged = false;
            setDocRev((n) => n + 1);
          }
        }, COALESCE_MS);
      }
    };
    const onDoc = () => {
      docChanged = true;
      bump();
    };
    const offs = [session.subscribe(onDoc), registry.subscribe(bump)];
    const poll = window.setInterval(bump, POLL_MS);
    return () => {
      offs.forEach((off) => off());
      window.clearInterval(poll);
      window.clearTimeout(t);
    };
  }, [session]);

  const [mode, setModeState] = useState<LessonMode | undefined>(() => runMode(docId));
  const setMode = useCallback(
    (m: LessonMode) => {
      setModeState(m);
      saveRunMode(docId, lesson.id, m);
    },
    [docId, lesson.id],
  );
  const [readSteps, setReadSteps] = useState<number[]>(() => runRead(docId));
  const markRead = useCallback(
    (i: number) =>
      setReadSteps((r) => {
        if (r.includes(i)) return r;
        const next = [...r, i];
        saveRunRead(docId, lesson.id, next);
        return next;
      }),
    [docId, lesson.id],
  );
  // A step that is an idea to take in is done once the learner has moved past it.
  const checks = useMemo(() => lesson.steps.map((s, i) => (s.kind === "read" ? { done: () => readSteps.includes(i) } : s)), [lesson, readSteps]);

  const [reached, setReached] = useState(() => runReached(docId));
  const total = lesson.steps.length;
  // Forward only: a ticked step stays ticked (coach.ts).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => advance(checks, reached, session.doc(), ui), [checks, reached, session, tick]);
  useEffect(() => {
    if (now === reached) return;
    setReached(now);
    saveRunReached(docId, lesson.id, now);
    recordProgress(lesson.id, now, total);
  }, [now, reached, docId, lesson.id, total]);

  const finished = now >= total;
  const step = finished ? null : lesson.steps[now];

  // ---------------------------------------------------------------- doing steps
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  /** Steps Show me has already tried to do (it never repeats one that still reads as not done). */
  const tried = useRef(new Set<number>());

  // A lesson that starts where another ended first rebuilds that work here (its setup), once per document.
  const [setUp, setSetUp] = useState(() => !lesson.setup?.length || runSetUp(docId));
  const [settingUp, setSettingUp] = useState<string | null>(null);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const started = !!mode;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const setupGenRef = useRef(0);
  useEffect(() => {
    if (setUp || !started || settingUp) return;
    setError(null);
    const gen = ++setupGenRef.current;
    let live = true;
    void (async () => {
      try {
        for (const s of lesson.setup ?? []) {
          if (!s.demo?.length || !live) continue;
          setSettingUp(s.title);
          await runStepDemo(s, session, lesson, dock);
        }
        if (!live) return;
        saveRunSetUp(docId, lesson.id);
        setSetUp(true);
      } catch (e) {
        if (live && mountedRef.current) setError(`Setting up the lesson's starting model failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (mountedRef.current && setupGenRef.current === gen) {
          setSettingUp(null);
          setTick((n) => n + 1);
        }
      }
    })();
    return () => {
      live = false;
    };
    // Depend on `started` (not `mode`) so switching between try/watch/step/tutor during setup does not abort or deadlock it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setUp, started, setupAttempt]);
  useEffect(() => {
    setNote(null);
    setError(null);
  }, [now]);

  /** Does step `i` (its demo, or moving past an idea); the error, or null. */
  const doStep = useCallback(
    async (i: number): Promise<string | null> => {
      const s = lesson.steps[i];
      if (!setUp) return "The lesson is still setting up its starting model.";
      if (!s || busy) return busy ? "Another step is still being done." : "There is no such step.";
      // An idea with nothing to show: taking it in is the step.
      if (s.kind === "read" && !s.demo?.length) {
        markRead(i);
        return null;
      }
      if (!s.demo?.length) return "This step has to be done by hand: follow its hint.";
      setBusy(true);
      setError(null);
      try {
        await runStepDemo(s, session, lesson, dock);
        // A read step's demo shows something that leaves no trace in the document (toolpaths, a
        // simulation, G-code): it moves on once that worked, and stays put when it failed.
        if (s.kind === "read") markRead(i);
        return null;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        return msg;
      } finally {
        setBusy(false);
        setTick((n) => n + 1);
      }
    },
    [busy, lesson, markRead, session, setUp, dock],
  );

  // Show me: the current step runs on its own, after a pause to read the last one.
  const firstRun = useRef(true);
  useEffect(() => {
    if (mode !== "watch" || paused || busy || error || finished || !step || !setUp) return;
    if (tried.current.has(now)) return;
    if (step.kind !== "read" && !step.demo?.length) return; // the learner's turn: nothing to show
    const wait = step.kind === "read" ? IDEA_MS : firstRun.current ? 700 : READ_MS;
    const t = window.setTimeout(() => {
      firstRun.current = false;
      tried.current.add(now);
      void doStep(now);
    }, wait);
    return () => window.clearTimeout(t);
  }, [mode, paused, busy, error, finished, step, now, doStep]);

  const check = () => {
    if (!step) return;
    let why: string | null = null;
    try {
      why = step.diagnose?.(session.doc(), ui) ?? null;
    } catch {
      why = null;
    }
    // The check says what is missing in English; shown translated, each piece on its own.
    setNote(why ? phrase(why) : `${phrase("Not done yet.")} ${phrase(step.hint)}`);
  };

  // ---------------------------------------------------------------- the voice tutor
  const [tutorOk, setTutorOk] = useState(() => !!loadVoiceSettings().apiKey.trim());
  useEffect(() => {
    if (!tutorOk) void probeServerGemini().then((on) => on && setTutorOk(true));
  }, [tutorOk]);
  const tutor = useRef<TutorSession | null>(null);
  const screenOn = useRef(false);
  const live = useRef({ now, step, finished, readSteps });
  live.current = { now, step, finished, readSteps };
  const tutorHost: TutorHost = useMemo(
    () => ({
      state: () => {
        const { now: i, step: s, finished: f } = live.current;
        const doc = session.doc();
        const model = ["sketch", "extrude", "revolve", "fillet", "chamfer", "shell", "hole"].map((k) => [k, feats(doc, k).length] as const).filter(([, n]) => n > 0);
        return {
          lesson: lesson.title,
          step: f ? "finished" : `${i + 1} of ${total}`,
          title: s?.title,
          do: s?.hint,
          why: s?.body,
          kind: s?.kind === "read" ? "an idea to explain (call next_step once explained)" : "something the learner does",
          done_steps: lesson.steps.slice(0, i).map((x) => x.title),
          next_steps: lesson.steps.slice(i + 1).map((x) => x.title),
          model: model.length ? model.map(([k, n]) => `${n} ${k}`).join(", ") : "empty",
        };
      },
      check: () => {
        const { step: s, finished: f } = live.current;
        if (f || !s) return { done: true, missing: null };
        if (s.kind === "read") return { done: false, missing: "This step is an idea to explain; call next_step once you have explained it." };
        let done = false;
        try {
          done = s.done(session.doc(), ui);
        } catch {
          done = false;
        }
        if (done) return { done: true, missing: null };
        let why: string | null = null;
        try {
          why = s.diagnose?.(session.doc(), ui) ?? null;
        } catch {
          why = null;
        }
        return { done: false, missing: why ?? `Not done yet. The step: ${s.hint}` };
      },
      showControl: () => {
        setCoach(true);
        setCollapsed(false);
        const s = live.current.step;
        return { shown: !!(s?.target && locate(s.target, dock)) };
      },
      hint: () => {
        const s = live.current.step;
        setNote(s?.hint ?? null);
        return s?.hint ?? "The lesson is finished.";
      },
      next: () => {
        const { now: i, step: s, finished: f } = live.current;
        if (f || !s) return { ok: false, reason: "The lesson is finished." };
        if (s.kind === "read") {
          markRead(i);
          return { ok: true, now: lesson.steps[i + 1]?.title ?? "finished" };
        }
        let done = false;
        try {
          done = s.done(session.doc(), ui);
        } catch {
          done = false;
        }
        return done ? { ok: true, now: lesson.steps[i + 1]?.title ?? "finished" } : { ok: false, reason: `Step ${i + 1} is not done yet: the learner does it, or asks you to do it for them.` };
      },
      doItForMe: async () => {
        const err = await doStep(live.current.now);
        return err ? { ok: false, error: err } : { ok: true };
      },
      readTool: async (name, args) => {
        const studio = activeStudio();
        if (!studio) return { ok: false, error: "There is no Component open to read." };
        const [{ runReadTool }, { asAgentHost }, { READ_TOOLS }] = await Promise.all([import("./guided/demo"), import("../ai/agent/host"), import("./tutor/tutorPrompt")]);
        return runReadTool(asAgentHost(studio), name, args, READ_TOOLS);
      },
      snapshot: async () => (screenOn.current ? viewJpeg() : null),
    }),
    [doStep, lesson, markRead, session, total, dock],
  );
  const onScreenChange = useCallback((on: boolean) => void (screenOn.current = on), []);
  const onSession = useCallback((s: TutorSession | null) => void (tutor.current = s), []);

  // What happens in the lesson, told to the tutor so it can react like an instructor would.
  const prevNow = useRef(now);
  useEffect(() => {
    if (mode !== "tutor" || !tutor.current) {
      prevNow.current = now;
      return;
    }
    if (now > prevNow.current) {
      const did = lesson.steps[now - 1]?.title;
      tutor.current.event(
        finished
          ? `The learner finished the last step ("${did}"): the lesson is complete. Congratulate them warmly in one or two sentences and say what they learned.`
          : `The learner finished step ${now} ("${did}"). Now step ${now + 1}: "${lesson.steps[now].title}". Praise briefly and introduce it.`,
      );
      if (screenOn.current) void tutor.current.look();
    }
    prevNow.current = now;
  }, [now, mode, finished, lesson]);
  useEffect(() => {
    if (mode === "tutor" && error) tutor.current?.event(`Doing step ${now + 1} failed: ${error}. Explain what went wrong in plain words and suggest what to try.`);
  }, [error, mode, now]);
  // Stuck: no progress for a while on a step the learner has to do.
  useEffect(() => {
    if (mode !== "tutor" || finished || !step || step.kind === "read") return;
    const t = window.setTimeout(() => {
      let why: string | null = null;
      try {
        why = step.diagnose?.(session.doc(), ui) ?? null;
      } catch {
        why = null;
      }
      tutor.current?.event(`The learner has made no progress on step ${now + 1} ("${step.title}") for a while.${why ? ` Still missing: ${why}` : ""} Offer help in one sentence: a tip, pointing at the control, or doing it for them.`);
    }, IDLE_MS);
    return () => window.clearTimeout(t);
  }, [mode, finished, step, now, session, docRev]);

  // ---------------------------------------------------------------- layout
  // ---------------------------------------------------------------- read aloud (ElevenLabs)
  const elevenOk = useSyncExternalStore(subscribeServerGemini, hasServerEleven, () => false);
  const [narrate, setNarrateState] = useState(loadNarrate);
  const setNarrate = (on: boolean) => {
    setNarrateState(on);
    saveNarrate(on);
  };
  // The tutor speaks for itself; reading aloud over it would be two voices at once.
  const narrating = narrate && elevenOk && mode !== "tutor";
  useNarration(narrating, finished ? `Lesson complete: ${lesson.title}.` : step ? narration(step) : null, (msg) => {
    setNarrate(false);
    setNote(msg);
  });

  const [collapsed, setCollapsed] = useState(false);
  const [coach, setCoach] = useState(true);
  // Show me does the steps itself: the pointer is for the ways where the learner acts.
  const pointing = coach && !collapsed && !!mode && (mode !== "watch" || (step?.kind !== "read" && !step?.demo?.length));
  const found = step?.target && pointing ? locate(step.target, dock) : null;
  const target = found?.el ?? null;
  const assistant = commandReady("panel.assistant");

  // The panel never hides the control a step needs: it moves to the other corner when they overlap.
  const asideRef = useRef<HTMLElement>(null);
  const [side, setSide] = useState<"right" | "left">("right");
  // Once per step, so a control wider than the gap between the corners can't make it flip back and forth.
  const movedFor = useRef(-1);
  useLayoutEffect(() => {
    const el = asideRef.current;
    if (!el || !target || movedFor.current === now) return;
    const a = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    if (a.left < t.right && t.left < a.right && a.top < t.bottom && t.top < a.bottom) {
      movedFor.current = now;
      setSide((s) => (s === "right" ? "left" : "right"));
    }
  }, [target, tick, now]);

  const next = finished ? nextLesson(lesson.id) : null;
  const yourTurn = !!step && step.kind !== "read" && !step.demo?.length;

  return (
    <>
      <aside ref={asideRef} className="lesson sh-lesson" aria-label={`Lesson: ${lesson.title}`} data-side={side} data-collapsed={collapsed ? "" : undefined}>
        <header className="sh-lesson-head">
          <span className="sh-lesson-titles">
            <strong className="sh-lesson-title">{phrase(lesson.title)}</strong>
            <span className="sh-lesson-count">{finished ? "Complete" : `Step ${now + 1} of ${total}`}</span>
          </span>
          {mode === "watch" && !finished && (
            <IconButton label={paused ? "Resume" : "Pause"} icon={paused ? Play : Pause} size={24} onClick={() => setPaused((p) => !p)} />
          )}
          {step?.target && !collapsed && mode && (
            <IconButton
              label={coach ? "Hide the pointer" : "Show me where"}
              description="Highlights the control this step needs."
              icon={LocateFixed}
              size={24}
              pressed={coach}
              onClick={() => setCoach((c) => !c)}
            />
          )}
          {elevenOk && mode !== "tutor" && (
            <IconButton
              label={narrate ? "Stop reading aloud" : "Read aloud"}
              description="Each step is read to you in an ElevenLabs voice."
              icon={narrate ? Volume2 : VolumeX}
              size={24}
              pressed={narrate}
              onClick={() => setNarrate(!narrate)}
            />
          )}
          <IconButton label={collapsed ? "Expand lesson" : "Collapse lesson"} icon={collapsed ? ChevronUp : ChevronDown} size={24} onClick={() => setCollapsed((c) => !c)} />
          <IconButton label="Close lesson" icon={X} size={24} onClick={onClose} />
        </header>
        <ProgressBar value={now} max={total} size={4} tone={finished ? "success" : "accent"} label="Lesson progress" className="sh-lesson-bar" />
        <div className="sh-lesson-body" hidden={collapsed}>
          {!mode ? (
            <div className="sh-lesson-choose">
              <p className="sh-lesson-summary">{phrase(lesson.summary)}</p>
              <p className="sh-lesson-ask-how">{phrase("How would you like to learn it?")}</p>
              <button type="button" className="sh-lesson-way" onClick={() => setMode("watch")}>
                <Play size={18} aria-hidden="true" />
                <span>
                  <strong>{phrase("Show me")}</strong>
                  <span>{phrase("Each step is done for you, with time to see why. Pause any time.")}</span>
                </span>
              </button>
              <button type="button" className="sh-lesson-way" onClick={() => setMode("step")}>
                <ArrowRight size={18} aria-hidden="true" />
                <span>
                  <strong>{phrase("Step by step")}</strong>
                  <span>{phrase("Press the arrow to do the next step when you are ready.")}</span>
                </span>
              </button>
              <button type="button" className="sh-lesson-way" onClick={() => setMode("try")}>
                <Hand size={18} aria-hidden="true" />
                <span>
                  <strong>{phrase("Let me try")}</strong>
                  <span>Do each step yourself; a pointer shows the control, and help is a click away.</span>
                </span>
              </button>
              {tutorOk && (
                <button type="button" className="sh-lesson-way sh-lesson-way--tutor" onClick={() => setMode("tutor")}>
                  <Mic size={18} aria-hidden="true" />
                  <span>
                    <strong>{phrase("Learn with a tutor")}</strong>
                    <span>{phrase("A voice tutor explains each tool and coaches you as you work. Talk or type, in English, Hindi, Tamil and more.")}</span>
                  </span>
                </button>
              )}
            </div>
          ) : (
            <>
              <Segmented aria-label={phrase("How to go through the lesson")} size={24} fullWidth value={mode} onValueChange={(v) => setMode(v as LessonMode)} options={tutorOk ? [...MODES, TUTOR_MODE] : MODES} />
              {mode === "tutor" && (
                <Suspense fallback={<p className="sh-lesson-status"><Spinner size={16} /> {phrase("Opening the tutor…")}</p>}>
                  <TutorStrip lesson={lesson} host={tutorHost} onSession={onSession} onScreenChange={onScreenChange} onEnd={() => setMode("try")} />
                </Suspense>
              )}
              <ol>
                {lesson.steps.map((s, i) => (
                  <li key={i} className={i < now ? "done" : i === now ? "current" : ""} aria-current={i === now ? "step" : undefined}>
                    <span className="tick" aria-hidden>
                      {i < now ? <Check size={12} /> : s.kind === "read" ? <BookOpen size={11} /> : i + 1}
                    </span>
                    <span>
                      <strong>{phrase(s.title)}</strong>
                      {i < now && <span className="ui-sr-only"> (done)</span>}
                      {i === now && (
                        <>
                          {/* The hint sits by the control while the pointer shows it; here otherwise. */}
                          {!target && <span className="sh-lesson-hint">{phrase(s.hint)}</span>}
                          {s.body && <span className="sh-lesson-why">{phrase(s.body)}</span>}
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
              {settingUp && (
                <p className="sh-lesson-status" role="status">
                  <Spinner size={16} /> {phrase("Setting up the starting model:")} {settingUp}…
                </p>
              )}
              {busy && (
                <p className="sh-lesson-status" role="status">
                  <Spinner size={16} /> {mode === "try" || mode === "tutor" ? "Doing it for you…" : `Doing “${step?.title}”…`}
                </p>
              )}
              {error && (
                <div className="sh-lesson-error" role="alert">
                  <p>{error}</p>
                  <Button variant="secondary" size="sm" icon={RotateCw} onClick={() => (setUp ? void doStep(now) : setSetupAttempt((n) => n + 1))}>
                    {phrase("Try again")}
                  </Button>
                </div>
              )}
              {note && (
                <p className="sh-lesson-note" role="status">
                  <SearchCheck size={14} aria-hidden="true" /> {note}
                </p>
              )}
              {mode === "watch" && yourTurn && !finished && <p className="sh-lesson-turn">{phrase("Your turn:")} {step!.hint}</p>}
              {finished ? (
                <div className="sh-lesson-finish" role="status">
                  <p className="lesson-done">
                    <CircleCheck size={16} aria-hidden="true" /> {phrase("Lesson complete. Nice work.")}
                  </p>
                  {next && onNext && (
                    <Button variant="primary" size="sm" icon={ArrowRight} onClick={() => onNext(next)}>
                      {phrase("Next:")} {phrase(next.title)}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="sh-lesson-actions-row">
                  {step?.kind === "read" && mode !== "watch" && (
                    <Button variant="primary" size="sm" icon={ArrowRight} loading={busy} onClick={() => void doStep(now)}>
                      {step.demo?.length ? "Show me" : "Got it"}
                    </Button>
                  )}
                  {mode === "step" && step?.kind !== "read" && !!step?.demo?.length && (
                    <Button variant="primary" size="sm" icon={ArrowRight} loading={busy} onClick={() => void doStep(now)}>
                      {phrase("Do this step")}
                    </Button>
                  )}
                  {(mode === "try" || mode === "tutor") && step?.kind !== "read" && !!step?.demo?.length && (
                    <Button variant="secondary" size="sm" icon={Wand2} loading={busy} onClick={() => void doStep(now)}>
                      {phrase("Do it for me")}
                    </Button>
                  )}
                  {mode !== "watch" && step?.kind !== "read" && (
                    <Button variant="ghost" size="sm" icon={SearchCheck} onClick={check}>
                      {phrase("Check my work")}
                    </Button>
                  )}
                  {assistant && mode === "try" && (
                    <Button variant="ghost" size="sm" icon={Sparkles} className="sh-lesson-ask" onClick={() => runCommand("panel.assistant")}>
                      {phrase("Ask the assistant")}
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </aside>
      {step && target && <CoachMark key={now} target={target} index={now} total={total} title={phrase(step.title)} hint={phrase(step.hint)} side={found?.target.side} />}
    </>
  );
}
