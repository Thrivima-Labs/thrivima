/**
 * The guest tour's card (tour.ts): the welcome choice (autoplay or a
 * walk-through), then each step with what it does, the arrow that runs the
 * next one, and the step's own controls (Talk, the AI render, the robot).
 * It floats over whatever page the tour is on and survives route changes.
 */
import { phrase } from "../../i18n";
import { ArrowRight, Bot, Check, FilePlus2, Mic, Pause, Play, RotateCw, Sparkles, Wand2, X } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { Button, IconButton, Spinner } from "../../ui";
import {
  bindTourRouter, closeTour, doTalkForMe, isRunning, newOwnDocument, next, openOrganizer, pressTalk, widthExpr, runStep, setPaused, startTour,
  STEPS, subscribeTour, TALK_PHRASE, tourState,
} from "./tour";
import "./tour.css";

export function GuestTour({ go }: { go: (path: string) => void }) {
  const s = useSyncExternalStore(subscribeTour, tourState);
  useEffect(() => bindTourRouter(go), [go]);
  if (s.phase === "off") return null;

  if (s.phase === "choose") {
    return (
      <div className="tour-scrim" role="dialog" aria-modal="true" aria-labelledby="tour-welcome-title">
        <div className="tour-welcome">
          <IconButton className="tour-close" size={28} icon={X} label="Close the tour" onClick={closeTour} />
          <h2 id="tour-welcome-title">{phrase("Welcome to Thrivima")}</h2>
          <p>{phrase("In about two minutes: build a 3D-printable desk organizer feature by feature, change it by voice, make pictures of it with Google AI, then watch a robot dog designed here walk.")}</p>
          <div className="tour-choices">
            <button type="button" className="tour-choice" onClick={() => startTour("autoplay")}>
              <Play size={22} aria-hidden="true" />
              <strong>{phrase("Autoplay")}</strong>
              <span>{phrase("Each step runs on its own, one after another. Pause any time.")}</span>
            </button>
            <button type="button" className="tour-choice" onClick={() => startTour("walk")}>
              <ArrowRight size={22} aria-hidden="true" />
              <strong>{phrase("Walk me through")}</strong>
              <span>{phrase("Press the arrow to run each step when you are ready.")}</span>
            </button>
          </div>
          <Button variant="ghost" size="md" onClick={closeTour}>{phrase("Skip, I'll explore on my own")}</Button>
        </div>
      </div>
    );
  }

  const step = STEPS[s.index];
  const st = s.states[s.index];
  const running = st === "running" || isRunning();
  const last = s.index === STEPS.length - 1;
  const canNext = !running && (st === "done" || st === "failed" || st === "todo") && !(last && st === "done");
  const width = widthExpr();
  return (
    <aside className="tour-card" aria-label={phrase("Guided tour")} aria-live="polite">
      <header className="tour-head">
        <span className="tour-count num">{s.index + 1} / {STEPS.length}</span>
        <span className="tour-mode">{s.mode === "autoplay" ? "Autoplay" : "Walk-through"}</span>
        {s.mode === "autoplay" && (
          <IconButton size={28} icon={s.paused ? Play : Pause} label={s.paused ? "Resume autoplay" : "Pause autoplay"} onClick={() => setPaused(!s.paused)} />
        )}
        <IconButton size={28} icon={X} label="Close the tour" onClick={closeTour} />
      </header>
      <ol className="tour-dots" aria-hidden="true">
        {STEPS.map((x, i) => <li key={x.id} data-state={s.states[i]} data-current={i === s.index || undefined} />)}
      </ol>
      <h3 className="tour-title">{step.title}{running && <Spinner size={16} />}</h3>
      <p className="tour-body">{step.body}</p>

      {step.kind === "talk" && (
        <div className="tour-extra">
          <p className="tour-phrase">“{TALK_PHRASE}”</p>
          <p className="tour-note">{phrase("Width now:")} <strong className="num">{width ?? "—"}</strong>{st === "done" && <Check size={14} aria-label="done" />}</p>
          <div className="tour-row">
            <Button variant="primary" size="md" icon={Mic} onClick={pressTalk}>{phrase("Start talking")}</Button>
            <Button variant="secondary" size="md" icon={Wand2} onClick={doTalkForMe} disabled={st === "done"} disabledReason="Already done">{phrase("Do it for me")}</Button>
          </div>
          {s.mode === "autoplay" && st === "running" && <p className="tour-note">{phrase("Autoplay does it for you in a few seconds if you don't speak.")}</p>}
        </div>
      )}

      {step.kind === "render" && (
        <div className="tour-extra">
          {st === "running" && <p className="tour-note"><Spinner size={16} /> {phrase("Making four pictures with Google AI in the Assistant panel…")}</p>}
          {st === "done" && <p className="tour-note"><Check size={16} aria-hidden="true" /> {phrase("Pick a picture in the Assistant panel to open it large, then Download.")}</p>}
          {st === "todo" && <Button variant="primary" size="md" icon={Sparkles} onClick={() => void runStep(s.index)}>{phrase("Generate images")}</Button>}
        </div>
      )}

      {step.kind === "robot" && st === "done" && (
        <div className="tour-row">
          <Button variant="secondary" size="md" icon={Bot} onClick={() => window.dispatchEvent(new CustomEvent("graphicad:play-trajectory"))}>{phrase("Play the gait again")}</Button>
        </div>
      )}

      {step.kind === "finish" && (
        <div className="tour-row">
          <Button variant="primary" size="md" icon={FilePlus2} onClick={newOwnDocument}>{phrase("Create a new document")}</Button>
          <Button variant="secondary" size="md" onClick={openOrganizer}>{phrase("Back to the organizer")}</Button>
        </div>
      )}

      {s.message && st === "failed" && <p className="tour-error" role="alert">{s.message}</p>}

      <footer className="tour-foot">
        {!last && (
          <Button
            variant={s.mode === "walk" ? "primary" : "secondary"}
            size="md"
            icon={ArrowRight}
            onClick={next}
            disabled={!canNext}
            disabledReason="This step is still running"
          >
            {st === "todo" ? "Run this step" : st === "failed" ? "Skip to the next step" : `Next: ${STEPS[s.index + 1].title}`}
          </Button>
        )}
        {st === "failed" && <Button variant="ghost" size="md" icon={RotateCw} onClick={() => void runStep(s.index)}>{phrase("Try again")}</Button>}
      </footer>
    </aside>
  );
}
