/**
 * The sign-in page below the fold: three chapters on one pinned frame, then
 * the closing call to action.
 *
 * The frame stays put while the reader scrolls through a tall track; the
 * scroll position picks the chapter and the step within it. The list on the
 * left and the part on the right (the 3D stage through StageBus, or the
 * drawing) reach each step together. Scrolling back undoes it all.
 */
import { phrase } from "../../../i18n";
import { m, type MotionValue, useMotionValueEvent, useScroll, useTransform, type Variants } from "framer-motion";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../../ui";
import { PartDrawing } from "./PartDrawing";
import { notify, type StageBus } from "./stage";
import { CHAPTERS, LANES, PROMPT, stepAt } from "./storyData";

const EASE = [0.2, 0.8, 0.2, 1] as const;
const rise: Variants = { hidden: { y: "110%" }, shown: { y: "0%", transition: { duration: 0.8, ease: EASE } } };
const fadeIn: Variants = { hidden: { opacity: 0 }, shown: { opacity: 1, transition: { duration: 0.7, ease: EASE } } };

interface Position {
  chapter: number;
  step: number;
}

export function Story({ root, bus, live, onStart, track }: { root: RefObject<HTMLElement | null>; bus: StageBus; live: boolean; onStart: (to: "register" | "login") => void; track: RefObject<HTMLDivElement | null> }) {
  const slot = useRef<HTMLDivElement>(null);
  const ctaSlot = useRef<HTMLDivElement>(null);
  const cta = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    bus.slots.part = slot.current;
    bus.slots.cta = ctaSlot.current;
    return () => {
      bus.slots.part = null;
      bus.slots.cta = null;
    };
  }, [bus]);

  const { scrollYProgress } = useScroll({ container: root, target: track, offset: ["start start", "end end"] });
  const { scrollYProgress: ctaIn } = useScroll({ container: root, target: cta, offset: ["start end", "end end"] });
  const [pos, setPos] = useState<Position>({ chapter: 0, step: -1 });
  useMotionValueEvent(scrollYProgress, "change", (v) => {
    const p = v * CHAPTERS.length;
    bus.chapters = p;
    notify(bus);
    const chapter = Math.min(CHAPTERS.length - 1, Math.floor(p));
    const step = stepAt(chapter, p - chapter);
    setPos((o) => (o.chapter === chapter && o.step === step ? o : { chapter, step }));
  });
  useMotionValueEvent(ctaIn, "change", (v) => {
    bus.cta = v;
    notify(bus);
  });
  // Chapter 01's request types itself as the reader scrolls into it.
  const typed = useTransform(scrollYProgress, [0, 0.1 / CHAPTERS.length], [0, PROMPT.length], { clamp: true });
  const prompt = useTransform(typed, (n) => PROMPT.slice(0, Math.round(n)));
  const done = useTransform(typed, (n): number => (n >= PROMPT.length ? 1 : 0));

  return (
    <>
      <section className="sh-story" aria-label={phrase("What Thrivima does")}>
        <div className="sh-story-track" ref={track}>
          <div className="sh-story-frame">
            <div className="sh-story-text">
              {CHAPTERS.map((ch, i) => (
                <Chapter key={ch.id} index={i} pos={pos} progress={scrollYProgress} prompt={i === 0 ? prompt : undefined} promptDone={done} />
              ))}
            </div>
            <div className="sh-story-slot" ref={slot} aria-hidden="true">
              {!live && <PartDrawing className="sh-auth-part-drawing" at={pos} />}
            </div>
          </div>
        </div>
      </section>
      <section className="sh-cta" ref={cta} aria-labelledby="sh-cta-title">
        <m.div className="sh-cta-copy" initial="hidden" whileInView="shown" viewport={{ root, once: true, amount: 0.4 }} transition={{ staggerChildren: 0.12 }}>
          <h2 id="sh-cta-title" className="sh-cta-title">
            <span className="sh-line">
              <m.span variants={rise}>{phrase("Your Ideas.")}</m.span>
            </span>
            <span className="sh-line">
              <m.span variants={rise}>{phrase("Engineered Into Reality.")}</m.span>
            </span>
          </h2>
          <m.p className="sh-cta-lead" variants={fadeIn}>
            {phrase("Create your account and open your first Component. It takes a minute.")}
          </m.p>
          <m.div className="sh-cta-actions" variants={fadeIn}>
            <m.div className="sh-cta-start-wrap" whileHover={{ y: -2 }} whileTap={{ y: 0 }} transition={{ duration: 0.2, ease: EASE }}>
              <Button variant="primary" size="xl" className="sh-auth-submit sh-cta-start" onClick={() => onStart("register")}>
                {phrase("Start Designing")}
              </Button>
            </m.div>
            <button type="button" className="sh-auth-link" onClick={() => onStart("login")}>
              {phrase("I already have an account")}
            </button>
          </m.div>
        </m.div>
        <div className="sh-cta-slot" ref={ctaSlot} aria-hidden="true">
          {!live && <PartDrawing className="sh-auth-part-drawing" at={{ chapter: 3, step: 0 }} />}
        </div>
      </section>
    </>
  );
}

const stagger: Variants = { hidden: {}, shown: { transition: { staggerChildren: 0.05, delayChildren: 0.12 } } };
const item: Variants = { hidden: { opacity: 0, x: -10 }, shown: { opacity: 1, x: 0, transition: { duration: 0.45, ease: EASE } } };

function Chapter({ index, pos, progress, prompt, promptDone }: { index: number; pos: Position; progress: MotionValue<number>; prompt?: MotionValue<string>; promptDone: MotionValue<number> }) {
  const ch = CHAPTERS[index];
  const active = pos.chapter === index;
  const step = active ? pos.step : index < pos.chapter ? ch.steps.length - 1 : -1;
  // This chapter's own progress, for the thin bar under its number.
  const fill = useTransform(progress, [index / CHAPTERS.length, (index + 1) / CHAPTERS.length], [0, 1], { clamp: true });
  const caret = useTransform(promptDone, [0, 1], [1, 0]);
  const history = ch.id === "collaboration";
  return (
    <m.article
      className="sh-chapter"
      aria-labelledby={`sh-chapter-${ch.id}`}
      initial={false}
      animate={{ opacity: active ? 1 : 0, y: active ? 0 : index < pos.chapter ? -32 : 32 }}
      transition={{ duration: 0.55, ease: EASE }}
      style={{ pointerEvents: active ? "auto" : "none" }}
    >
      <div className="sh-chapter-head">
        <span className="sh-chapter-n">{ch.n}</span>
        <span className="sh-chapter-bar" aria-hidden="true">
          <m.span style={{ scaleX: fill }} />
        </span>
      </div>
      <h2 id={`sh-chapter-${ch.id}`} className="sh-chapter-title">
        {ch.title}
      </h2>
      <p className="sh-chapter-text">{ch.text}</p>
      {prompt && (
        <p className="sh-prompt">
          <span className="sh-prompt-label">{phrase("Prompt")}</span>
          <span className="sh-prompt-text">
            <m.span>{prompt}</m.span>
            <m.span className="sh-prompt-caret" style={{ opacity: caret }} aria-hidden="true" />
          </span>
        </p>
      )}
      <div className={history ? "sh-steps-box is-history" : "sh-steps-box"}>
        {history && <History step={step} />}
        <m.ol className="sh-steps" variants={stagger} initial="hidden" animate={active ? "shown" : "hidden"}>
          {ch.steps.map((s, i) => (
            <m.li key={s.label} variants={item} className={i < step ? "is-done" : i === step ? "is-current" : undefined} aria-current={i === step ? "step" : undefined}>
              <span className="sh-step-label">{s.label}</span>
              <span className="sh-step-value">{s.value}</span>
            </m.li>
          ))}
        </m.ol>
      </div>
    </m.article>
  );
}

/** Chapter 03's history as a branch graph: main on the left, the branch to its right, drawn as the steps arrive. */
function History({ step }: { step: number }) {
  const row = 46;
  const x = (lane: number) => 7 + lane * 18;
  const y = (i: number) => row / 2 + i * row;
  const reached = (i: number) => step >= i;
  const segments = [
    { d: `M${x(0)} ${y(0)} V${y(2)}`, at: 2, branch: false },
    { d: `M${x(0)} ${y(2)} V${y(4)}`, at: 4, branch: false },
    { d: `M${x(0)} ${y(0)} C${x(0)} ${y(0) + 24} ${x(1)} ${y(1) - 24} ${x(1)} ${y(1)}`, at: 1, branch: true },
    { d: `M${x(1)} ${y(1)} V${y(3)}`, at: 3, branch: true },
    { d: `M${x(1)} ${y(3)} C${x(1)} ${y(3) + 24} ${x(0)} ${y(4) - 24} ${x(0)} ${y(4)}`, at: 4, branch: true },
  ];
  return (
    <svg className="sh-history" width="36" height={row * LANES.length} aria-hidden="true">
      {segments.map((s) => (
        <m.path key={s.d} d={s.d} className={s.branch ? "sh-history-line is-branch" : "sh-history-line"} initial={false} animate={{ pathLength: reached(s.at) ? 1 : 0 }} transition={{ duration: 0.5, ease: EASE }} />
      ))}
      {LANES.map((lane, i) => (
        <circle key={i} cx={x(lane)} cy={y(i)} r={i === 3 ? 4.5 : 4} className={`sh-history-node${lane ? " is-branch" : ""}${reached(i) ? " is-on" : ""}`} />
      ))}
    </svg>
  );
}
