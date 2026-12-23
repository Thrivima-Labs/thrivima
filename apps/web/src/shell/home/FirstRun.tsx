/**
 * The welcome on the home page, in either mode (plan M3 task 8): it opens for
 * someone who hasn't seen it, and Help → "Show the welcome again" reopens it.
 * A choice opens its document straight away: a lesson made from its template
 * (through the API in server mode), or the sample with the Customizer lesson
 * pointing at the real controls.
 */
import { useState } from "react";
import { LESSON_INDEX } from "../../learn/lessons/index";
import type { FirstRunChoice } from "../../learn/firstRun";
import { attachLesson } from "../../learn/lessonRun";
import { markOnboardingSeen, Onboarding, onboardingSeen } from "../../learn/Onboarding";
import { friendlyError, toast, usePhone } from "../../ui";
import { startLesson } from "../lessons";
import type { AppPrefs } from "../prefs";
import type { HomeSource } from "./types";
import { useComingFrom } from "./welcome";

/** The lesson that tours the sample: its Customizer, then its code. */
const SAMPLE_TOUR = "customizer";

/** The welcome dialog and the function that shows it again. */
export function useFirstRun(source: HomeSource, go: (path: string) => void, prefs: AppPrefs) {
  const phone = usePhone();
  // Not by itself on a phone: it asks which CAD program someone comes from and teaches keyboard shortcuts. Help still opens it.
  const [open, setOpen] = useState(() => !phone && !onboardingSeen());
  const [busy, setBusy] = useState(false);
  const comingFrom = useComingFrom(prefs);

  const done = () => {
    markOnboardingSeen();
    setOpen(false);
  };
  const choose = async (c: FirstRunChoice) => {
    markOnboardingSeen();
    if (c.kind === "learn" || c.kind === "guide") {
      setOpen(false);
      go(c.kind === "guide" ? `learn/guide:${c.guide}` : "learn");
      if (c.kind === "learn" && c.pathway) setTimeout(() => document.getElementById(`pw-${c.pathway}`)?.scrollIntoView({ block: "start" }), 80);
      return;
    }
    setBusy(true);
    try {
      if (c.kind === "lesson") {
        const lesson = LESSON_INDEX.find((l) => l.id === c.lesson);
        if (lesson) await startLesson(lesson, go);
      } else {
        const made = await source.create("sample");
        const id = /^d\/([^/]+)/.exec(made.path)?.[1];
        if (id) attachLesson(id, SAMPLE_TOUR);
        go(made.path);
      }
      setOpen(false);
    } catch (e) {
      toast({ tone: "danger", title: "Couldn't open it", description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };

  const overlay = <Onboarding open={open} mode={source.mode} comingFrom={comingFrom} busy={busy} onChoose={(c) => void choose(c)} onSkip={done} />;
  const replay = () => {
    markOnboardingSeen(false);
    setOpen(true);
  };
  return { overlay, replay };
}
