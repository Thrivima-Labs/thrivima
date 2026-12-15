/**
 * The first-run welcome (plan M3 task 8; SH-10, SH-17). Eager: the home page
 * opens with it.
 *
 * A real modal: Esc, the close button and "Skip for now" dismiss it, focus
 * stays inside while it is open and returns to the page after. Choose who you
 * are and the CAD you know (which sets the mouse controls, D-21); it then
 * recommends one place to start, a lesson on the real controls or the sample,
 * and opens it. The recommendation's box is always there, so choosing moves
 * nothing.
 */
import { phrase, useLearnText } from "../i18n";
import { BookOpen, Code2, Compass, GraduationCap, Ruler, Sprout } from "lucide-react";
import { useState } from "react";
import { Button, Dialog, disabledOf, Field, Icon, type IconComponent, Kbd, RadioCards, Select } from "../ui";
import { PATHWAYS } from "./content";
import { type FirstRunChoice, type FirstRunOption, recommend } from "./firstRun";

const ONBOARD_KEY = "graphicad.onboarded";

const PERSONA_ICON: Record<string, IconComponent> = { beginner: Sprout, engineer: Ruler, coder: Code2 };
const CHOICE_ICON: Record<FirstRunChoice["kind"], IconComponent> = { lesson: GraduationCap, sample: Compass, guide: BookOpen, learn: BookOpen };

export interface OnboardingProps {
  open: boolean;
  mode: "local" | "server";
  /** A start was chosen: open the lesson, the sample, a guide or Learn. */
  onChoose: (choice: FirstRunChoice) => void;
  /** Closed without a choice: the × button, Esc or "Skip for now". */
  onSkip: () => void;
  /** D-21: "Which CAD are you coming from?" sets the mouse preset that feels familiar. */
  comingFrom?: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void };
  /** Set while the chosen start is being made (a server document), so the button shows it. */
  busy?: boolean;
}

export function Onboarding({ open, mode, onChoose, onSkip, comingFrom, busy }: OnboardingProps) {
  // Lesson and guide text in the interface language, fetched when this opens.
  useLearnText();
  const [persona, setPersona] = useState<string | null>(null);
  const rec = persona ? recommend(persona, comingFrom?.value ?? "none", mode) : null;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onSkip()}
      title={phrase("Welcome to Thrivima")}
      description="Tell us where you're starting from and we'll open the right first step. You can change course any time from Learn."
      size={560}
      className="sh-welcome"
      footer={
        <>
          <Button variant="ghost" onClick={onSkip}>
            {phrase("Skip for now")}
          </Button>
          <Button variant="secondary" icon={BookOpen} onClick={() => onChoose({ kind: "learn", pathway: persona ?? "" })}>
            {phrase("Browse Learn")}
          </Button>
          <Button
            variant="primary"
            icon={rec ? CHOICE_ICON[rec.primary.choice.kind] : GraduationCap}
            loading={busy}
            {...disabledOf({ disabled: !rec, disabledReason: "Choose a starting point first" })}
            onClick={() => rec && onChoose(rec.primary.choice)}
          >
            {rec?.primary.label ?? "Start"}
          </Button>
        </>
      }
    >
      <RadioCards
        label="Choose a starting point"
        hideLabel
        layout="grid"
        columns={3}
        className="sh-personas"
        value={persona}
        onValueChange={setPersona}
        options={PATHWAYS.map((p) => ({ value: p.id, label: p.audience, description: p.title, icon: PERSONA_ICON[p.id] ?? GraduationCap, data: { "data-persona": p.id } }))}
      />
      {comingFrom && (
        <Field label="Which CAD are you coming from?" hint="We'll set the mouse controls you're used to. Change them any time in Preferences.">
          <Select value={comingFrom.value} onValueChange={comingFrom.onChange} options={comingFrom.options} />
        </Field>
      )}
      <section className="sh-welcome-rec" aria-live="polite" aria-label={phrase("Where to start")}>
        {rec ? (
          <>
            <Suggestion option={rec.primary} />
            {rec.secondary && (
              <button type="button" className="sh-welcome-alt" onClick={() => onChoose(rec.secondary!.choice)}>
                <Icon icon={CHOICE_ICON[rec.secondary.choice.kind]} size={16} />
                <span>
                  {phrase("Or:")} <strong>{phrase(rec.secondary.title)}</strong>
                </span>
              </button>
            )}
          </>
        ) : (
          <p className="sh-welcome-placeholder">{phrase("Choose a starting point above to see where to begin.")}</p>
        )}
      </section>
      <p className="sh-welcome-tip">
        Anywhere in Thrivima, <Kbd shortcut="Mod+K" /> {phrase("finds any command and")} <Kbd shortcut="F1" /> {phrase("opens help for the tool you're using. In a Component you can also ask the Assistant.")}
      </p>
    </Dialog>
  );
}

function Suggestion({ option }: { option: FirstRunOption }) {
  return (
    <div className="sh-welcome-pick">
      <Icon icon={CHOICE_ICON[option.choice.kind]} size={20} className="sh-welcome-pick-icon" />
      <div className="sh-welcome-pick-text">
        <span className="sh-welcome-pick-kicker">{phrase("Recommended for you")}</span>
        <strong>{phrase(option.title)}</strong>
        <span>{option.detail}</span>
      </div>
    </div>
  );
}

export const onboardingSeen = () => {
  try {
    return localStorage.getItem(ONBOARD_KEY) === "1";
  } catch {
    return true;
  }
};
export const markOnboardingSeen = (v = true) => {
  try {
    if (v) localStorage.setItem(ONBOARD_KEY, "1");
    else localStorage.removeItem(ONBOARD_KEY);
  } catch {
    /* ignore */
  }
};
