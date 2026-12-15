/**
 * Where the welcome sends someone (plan M3 task 8; SH-10, SH-17): from who
 * they are and which CAD they know, one recommended start (a lesson on the
 * real controls, or the sample) and a second choice. Pure, for tests.
 *
 * Local mode builds no Component geometry, so there it never recommends a
 * Component lesson: beginners get the sample's Customizer lesson instead.
 */

export type FirstRunChoice = { kind: "lesson"; lesson: string } | { kind: "sample" } | { kind: "guide"; guide: string } | { kind: "learn"; pathway: string };

export interface FirstRunOption {
  choice: FirstRunChoice;
  /** The button's text: "Start the lesson". */
  label: string;
  /** What it is, one line: "Your first part · 6 min". */
  title: string;
  detail: string;
}

export interface Recommendation {
  primary: FirstRunOption;
  secondary: FirstRunOption | null;
}

const FIRST_PART: FirstRunOption = {
  choice: { kind: "lesson", lesson: "first-part" },
  label: "Start the lesson",
  title: "Your first part · 6 min",
  detail: "Sketch a plate, dimension it and extrude it. A pointer shows each control as you go.",
};

const CUSTOMIZER: FirstRunOption = {
  choice: { kind: "lesson", lesson: "customizer" },
  label: "Start the lesson",
  title: "OpenSCAD with the Customizer · 4 min",
  detail: "Change a ready-made enclosure with sliders, then add a slider of your own.",
};

/** The same lesson, put for someone new to CAD: no code to start with. */
const SLIDERS: FirstRunOption = {
  choice: { kind: "lesson", lesson: "customizer" },
  label: "Start the lesson",
  title: "Change a ready-made model · 4 min",
  detail: "Resize an enclosure with sliders, no drawing needed. A pointer shows each control as you go.",
};

const SAMPLE: FirstRunOption = {
  choice: { kind: "sample" },
  label: "Open the sample",
  title: "An enclosure to explore",
  detail: "A parametric box written in OpenSCAD. A pointer shows the controls to try: resize it with sliders, then read the code.",
};

/** The guide written for someone coming from that CAD, when there is one. */
const COMING_FROM_GUIDE: Record<string, { id: string; title: string }> = {
  solidworks: { id: "coming-from-solidworks", title: "Coming from SolidWorks" },
  fusion: { id: "coming-from-fusion", title: "Coming from Fusion" },
  onshape: { id: "coming-from-onshape", title: "Coming from Onshape" },
};

function guideOption(id: string, title: string): FirstRunOption {
  return { choice: { kind: "guide", guide: id }, label: "Read the guide", title, detail: "What's the same, what's different, and the shortcuts you know." };
}

const BASICS: FirstRunOption = { choice: { kind: "guide", guide: "basics" }, label: "Read the guide", title: "Thrivima in 5 minutes", detail: "Documents, tabs, the mouse, and where everything is." };

export function recommend(persona: string, comingFrom: string, mode: "local" | "server"): Recommendation {
  const guide = COMING_FROM_GUIDE[comingFrom];
  const fromGuide = guide ? guideOption(guide.id, guide.title) : null;
  switch (persona) {
    case "coder":
      return { primary: CUSTOMIZER, secondary: guideOption("coming-from-openscad", "Coming from OpenSCAD") };
    case "engineer":
      return mode === "server" ? { primary: FIRST_PART, secondary: fromGuide ?? SAMPLE } : { primary: SAMPLE, secondary: fromGuide ?? BASICS };
    default:
      return mode === "server" ? { primary: FIRST_PART, secondary: SAMPLE } : { primary: SLIDERS, secondary: BASICS };
  }
}
