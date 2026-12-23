/**
 * What a phone's simple view shows over the canvas (docs/design/mobile-chat.md §7), from what simpleTalk.ts decided:
 *
 * - SimpleStage, the middle of the screen while there is no design: what will happen, and what is happening. A request
 *   can take minutes, and the canvas is empty then; without this the only sign of life was one small line.
 * - SimpleCard, the one card above the message box: what was said, asked, undone, is being done, or went wrong.
 * - NextSteps, the one row under it: Save, Undo or Redo, and words that start the next request.
 */
import { phrase } from "../../i18n";
import { Check, CircleAlert, Download, Redo2, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NameBox } from "../../shell/home/examples/NameBox";
import { Button, IconButton, Spinner } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import type { LiveRun } from "./runs";
import { ACTION_WORDS, doneSteps, NEXT_CHIPS, type SimpleAction, type SimpleCard as Card, waitingNote, workingWords } from "./simpleTalk";

/** Renders again every second while `on`: words that follow the time. */
function useTick(on: boolean): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

/** `value` while it is there, and for `ms` more once it has gone: time to fade. */
export function useLingering<T>(value: T | null, ms: number): { value: T | null; leaving: boolean } {
  const [kept, setKept] = useState<T | null>(value);
  useEffect(() => {
    if (value !== null) return setKept(value);
    const t = setTimeout(() => setKept(null), ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value === null, ms]);
  return { value: value ?? kept, leaving: value === null && kept !== null };
}

/** Whether less than `ms` have gone by since `at` (a time in ms): renders again when they have. */
export function useFresh(at: number | undefined, ms: number): boolean {
  const [, wake] = useState(0);
  useEffect(() => {
    if (at === undefined) return;
    const t = setTimeout(() => wake((n) => n + 1), at + ms - Date.now());
    return () => clearTimeout(t);
  }, [at, ms]);
  return at !== undefined && Date.now() < at + ms;
}

export type StageMode =
  /** Nothing asked yet. */
  | "idle"
  /** The card below says something about it: the cube alone, so the screen is never a dark hole. */
  | "still"
  /** Sent, and not started yet: a slow connection. */
  | "waiting"
  | "working"
  /** Made, and still being drawn. */
  | "opening";

export function SimpleStage({ mode, live, prompt, leaving = false }: { mode: StageMode; live: LiveRun | null; /** The words being worked on. */ prompt: string; leaving?: boolean }) {
  useTick(mode === "working");
  const works = mode === "working" || mode === "waiting" || mode === "opening";
  const all = live ? doneSteps(live.steps, Infinity) : [];
  // The last few, each keyed by its place in the whole list: a design is often the same two steps over and over.
  const from = Math.max(0, all.length - 3);
  const done = all.slice(from);
  const title = mode === "working" && live ? `${phrase(workingWords(live))}…` : mode === "opening" ? `${phrase("Opening your design")}…` : mode === "waiting" ? `${phrase("Getting ready")}…` : mode === "idle" ? phrase("Say what to make") : "";
  // Where the light on the cube is follows the clock: the card of a design on its way and the page that takes over from it show the same.
  const [light] = useState(() => ({ animationDelay: `-${Date.now() % 2600}ms` }));
  const note = live ? waitingNote((Date.now() - (live.started ?? live.since)) / 1000, live.offline) : [];
  return (
    <div className={`ai-stage is-${mode}${works ? " is-working" : ""}${leaving ? " is-leaving" : ""}`} aria-hidden={leaving || undefined}>
      <svg className="ai-stage-cube" viewBox="0 0 96 104" width="89" height="96" aria-hidden="true">
        <path className="ai-stage-base" d="M48 4 90 28v48L48 100 6 76V28Z M6 28l42 24 42-24 M48 52v48" />
        <path className="ai-stage-draw" style={light} pathLength={1} d="M48 4 90 28v48L48 100 6 76V28L48 4 M6 28l42 24 42-24 M48 52v48" />
      </svg>
      {title && !leaving && (
        <div className="ai-stage-words">
          <p key={title} className="ai-stage-title">{title}</p>
          {mode === "idle" && <p className="ai-stage-note">{phrase("It appears here.")}</p>}
          {(mode === "working" || mode === "waiting") && prompt && <p className="ai-stage-prompt">“{prompt}”</p>}
          {mode === "working" && (done.length > 0 ? (
            <ul className="ai-stage-steps">
              {done.map((t, i) => <li key={from + i}><Check size={18} {...ICON_STROKE} aria-hidden="true" />{phrase(t)}</li>)}
            </ul>
          ) : (
            <p className="ai-stage-note ai-stage-wait">{note.map((l) => <span key={l}>{phrase(l)}</span>)}</p>
          ))}
        </div>
      )}
    </div>
  );
}

/** Words cut at some number of lines (CSS), with a way to the rest of them at their end. */
function Clipped({ text, className, onMore, onClipped }: { text: string; className: string; onMore: () => void; onClipped: (clipped: boolean) => void }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  const say = useRef(onClipped);
  say.current = onClipped;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const look = () => {
      const c = el.scrollHeight > el.clientHeight + 2;
      setClipped(c);
      say.current(c);
    };
    const ro = new ResizeObserver(look);
    ro.observe(el);
    look();
    return () => ro.disconnect();
  }, [text]);
  return (
    <div className="ai-card-text">
      <p ref={ref} className={className}>{text}</p>
      {clipped && <button type="button" className="ai-card-more" onClick={(e) => (e.stopPropagation(), onMore())}>{phrase("Read all")}</button>}
    </div>
  );
}

export interface SimpleCardProps {
  card: Card;
  /** It is on its way out: it fades, and the rest stays where it is. */
  leaving: boolean;
  /** Opens the chat, where all of it is. */
  onOpen: () => void;
  onAction: (a: SimpleAction) => void;
  /** Takes away what went wrong: read, perhaps in front of others, and not to be tried again. */
  onClose: () => void;
  /** Yes or no, to a question that needs one. */
  onAnswer: (yes: boolean) => void;
  /** Whether the words were cut short: a reply not read to its end leaves a dot on Show chat. */
  onClipped: (clipped: boolean) => void;
  /** The ready-made key ring tag asks for a name: this card has a box for it. */
  onName?: (name: string) => void;
}

export function SimpleCard({ card, leaving, onOpen, onAction, onClose, onAnswer, onClipped, onName }: SimpleCardProps) {
  useTick(card.kind === "working");
  if (card.kind === "working") {
    if (card.quiet) return <span className="ui-sr-only">{phrase(card.text)}</span>;
    return (
      <div className="ai-card is-working">
        <Spinner size={16} label="" />
        {/* Heard once: the words that change with the time are for the eye. */}
        <span className="ui-sr-only">{phrase("Making your change")}</span>
        <span className="ai-card-line" aria-hidden="true">{phrase(card.text)}…</span>
      </div>
    );
  }
  const cls = (kind: string) => `ai-card is-${kind}${leaving ? " is-leaving" : ""}`;
  if (card.kind === "undone") return <div className={cls("undone")}><span className="ai-card-line">{phrase("Undone.")}</span>{card.note && <p className="ai-card-used">{phrase(card.note)}</p>}</div>;
  if (card.kind === "trouble") {
    const { text, action, calm } = card.trouble;
    if (calm) return <div className={cls("undone")}><span className="ai-card-line">{phrase(text)}</span></div>;
    return (
      <div className={cls("trouble")}>
        <CircleAlert size={20} {...ICON_STROKE} aria-hidden="true" className="ai-card-warn" />
        <p className="ai-card-words">{phrase(text)}</p>
        <IconButton className="ai-card-close" label="Close" icon={X} onClick={onClose} />
        {action && <Button className="ai-card-act" variant="primary" onClick={() => onAction(action)}>{phrase(ACTION_WORDS[action])}</Button>}
      </div>
    );
  }
  if (card.kind === "asks") {
    return (
      <div className={cls("asks")} onClick={onOpen}>
        <Clipped key={card.id} text={card.text} className="ai-card-words is-question" onMore={onOpen} onClipped={onClipped} />
        {card.used && <p className="ai-card-used">{card.used}</p>}
        {card.confirm && (
          <div className="ai-card-yesno" role="group" aria-label={phrase("Answer the assistant")} onClick={(e) => e.stopPropagation()}>
            <Button className="ai-card-act is-no" variant="secondary" onClick={() => onAnswer(false)}>{phrase("No, keep it")}</Button>
            <Button className="ai-card-act" variant="danger" onClick={() => onAnswer(true)}>{phrase("Yes, go ahead")}</Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={cls("said")} onClick={onName ? undefined : onOpen}>
      {card.made && <p className="ai-card-made">{phrase("You made it!")}</p>}
      <Clipped key={card.id} text={card.text} className="ai-card-words" onMore={onOpen} onClipped={onClipped} />
      {card.used && <p className="ai-card-used">{card.used}</p>}
      {onName && <NameBox onPut={onName} />}
    </div>
  );
}

export interface NextStepsProps {
  /** Keeps the design; null where there is none, or nothing may be kept. */
  onSave: (() => void) | null;
  /** Save is the next tap we hope for: lime. Beside a card with a button of its own it is not. */
  lead: boolean;
  onUndo: (() => void) | null;
  onRedo: (() => void) | null;
  /** Puts a chip's words in the box; null where nothing can be changed. */
  onChip: ((words: string) => void) | null;
}

export function NextSteps({ onSave, lead, onUndo, onRedo, onChip }: NextStepsProps) {
  // Right after an undo its place belongs to the way back; undoing further waits beside it.
  const undo = onUndo && <Button className="ai-next-btn" icon={Undo2} onClick={onUndo}>{phrase("Undo")}</Button>;
  return (
    <div className="ai-next ai-phone-overlay" role="group" aria-label={phrase("What to do next")}>
      {onSave && <Button className={`ai-next-btn${lead ? " is-lead" : ""}`} variant={lead ? "primary" : "secondary"} icon={Download} onClick={onSave}>{phrase("Save")}</Button>}
      {onRedo ? <Button className="ai-next-btn" icon={Redo2} onClick={onRedo}>{phrase("Redo")}</Button> : undo}
      {(onChip || (onRedo && undo)) && (
        <div className="ai-next-chips">
          {onRedo && undo}
          {onChip && NEXT_CHIPS.map((c) => <button key={c.label} type="button" className="ai-next-chip" onClick={() => onChip(phrase(c.prompt))}>{phrase(c.label)}</button>)}
        </div>
      )}
    </div>
  );
}
