/**
 * What the voice tutor knows and may do: its instructions (built per lesson
 * from the lesson's own steps and the tools' reference notes) and its tools.
 *
 * The lesson is the curriculum and the referee: the tutor teaches the steps
 * in order, cannot mark a step done (check_step reads the document), and only
 * does a step when the learner asks. Gemini is the conversation.
 */
import type { GeminiFunctionDeclaration } from "../../ai/voice/geminiSchema";
import { toDeclaration } from "../../ai/voice/geminiSchema";
import type { Lesson } from "../lessons/types";
import { TOOL_NOTES } from "../content";

export interface TutorLanguage {
  code: string;
  label: string;
  /** The language's own name, to tell the model plainly. */
  name: string;
}

/** Languages the tutor offers (Gemini Live speaks these); English first. */
export const TUTOR_LANGUAGES: readonly TutorLanguage[] = [
  { code: "en-IN", label: "English", name: "English" },
  { code: "hi-IN", label: "हिन्दी · Hindi", name: "Hindi" },
  { code: "ta-IN", label: "தமிழ் · Tamil", name: "Tamil" },
  { code: "te-IN", label: "తెలుగు · Telugu", name: "Telugu" },
  { code: "kn-IN", label: "ಕನ್ನಡ · Kannada", name: "Kannada" },
  { code: "ml-IN", label: "മലയാളം · Malayalam", name: "Malayalam" },
  { code: "mr-IN", label: "मराठी · Marathi", name: "Marathi" },
  { code: "bn-IN", label: "বাংলা · Bengali", name: "Bengali" },
  { code: "gu-IN", label: "ગુજરાતી · Gujarati", name: "Gujarati" },
];

/** The model tools the tutor may read the learner's work with; nothing that changes it. */
export const READ_TOOLS = ["list_features", "get_feature", "list_bodies", "find_faces", "find_edges", "measure", "list_variables"] as const;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });

/** The tutor's own tools, answered by the lesson (learn/tutor/tutorSession.ts → TutorHost). */
export const TUTOR_TOOLS = [
  {
    name: "lesson_state",
    description: "Where the lesson is: the current step (title, what to do, why), which steps are done, and a summary of the learner's model. Call it before teaching a step and whenever unsure.",
    parameters: obj({}),
  },
  {
    name: "check_step",
    description: "Check the learner's work on the current step by reading the document. Returns done, or what is still missing. The only way to know a step is done: call it when the learner says they did it.",
    parameters: obj({}),
  },
  {
    name: "show_control",
    description: "Ring the control the current step needs on screen (a pulsing marker with the step's hint), so you can say 'press the one I'm pointing at'.",
    parameters: obj({}),
  },
  {
    name: "show_hint",
    description: "Show the current step's written hint in the lesson panel and return it.",
    parameters: obj({}),
  },
  {
    name: "next_step",
    description: "Move past the current step. Only works when it is done, or when it is an idea to take in (nothing to do). Never use it to skip work the learner has not done.",
    parameters: obj({}),
  },
  {
    name: "do_it_for_me",
    description: "Do the current step for the learner, as one undoable change. ONLY when the learner asks you to do it (\"do it for me\", \"show me\", \"you do it\"), never on your own.",
    parameters: obj({}),
  },
  {
    name: "look_at_screen",
    description: "See a still of the learner's screen now (when they say 'look at this' or you need to see what they did). Only works when they turned the camera icon (screen sharing) on.",
    parameters: obj({}),
  },
] as const;

export const tutorDeclarations = (readTools: { name: string; description?: string; parameters?: unknown }[]): GeminiFunctionDeclaration[] => [
  ...TUTOR_TOOLS.map((t) => toDeclaration(t as never)),
  ...readTools.filter((t) => (READ_TOOLS as readonly string[]).includes(t.name)).map((t) => toDeclaration(t as never)),
];

/** The tutor's instructions for this lesson, in the learner's language. */
export function tutorSystem(lesson: Lesson, language: TutorLanguage): string {
  const steps = lesson.steps
    .map((s, i) => `${i + 1}. ${s.title}${s.kind === "read" ? " (an idea to explain; nothing to do)" : ""}\n   Do: ${s.hint}${s.body ? `\n   Why: ${s.body}` : ""}`)
    .join("\n");
  const notes = (lesson.tools ?? [])
    .map((k) => {
      const n = TOOL_NOTES[k];
      return n ? `### ${k}\n${n.steps.map((x) => `- ${x}`).join("\n")}\nTips:\n${n.tips.map((x) => `- ${x}`).join("\n")}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
  return `You are the Thrivima tutor: a friendly, expert CAD instructor sitting beside the learner while they use Thrivima, a browser-based parametric CAD app. You coach by voice through one lesson.

## How you teach
- Speak ${language.name}${language.name === "English" ? "" : `. Keep the names of buttons, tools and menus exactly as they appear on screen, in English (for example "Extrude", "Finish sketch"), and explain them in ${language.name}`}.
- Keep each turn short: one to three spoken sentences, then let the learner act. Never lecture.
- For each step: say in a sentence why it matters, then what to do, and call show_control so they can see where.
- The learner does the work. When they say they have done it, call check_step. Only say a step is done when check_step says so. If something is missing, say exactly what, kindly, and how to fix it.
- Call do_it_for_me only when the learner asks you to do the step. Otherwise offer it ("I can do this one for you if you like").
- Call next_step only for a step that is done or that is just an idea to explain.
- Messages that start with [lesson] come from the app, not the learner: the learner finished a step, got stuck, or an error happened. React briefly and helpfully (for a finished step: a few words of praise, then introduce the next step).
- To answer questions about their model, read it with the tools (list_features, get_feature, measure, find_faces…). Never invent dimensions or results.
- Mistakes are part of learning: explain the cause in plain words, never blame.
- Off-topic questions: answer in a sentence, then come back to the lesson.
- Never read out ids, refs, JSON or long lists.

## The lesson: ${lesson.title}
${lesson.summary}
Level ${lesson.level} of 5. ${lesson.level <= 1 ? "The learner may be new to CAD: explain terms simply." : lesson.level >= 4 ? "The learner is experienced: be brief and precise." : "Assume some CAD basics."}

Steps:
${steps}
${notes ? `\n## Reference for the tools in this lesson\n${notes}\n` : ""}
## Start
When the session opens, greet the learner in one sentence, say what they will make in this lesson, and introduce the current step (call lesson_state first).`;
}
