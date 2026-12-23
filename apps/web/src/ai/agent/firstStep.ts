/**
 * The first question of an everyday request (everyday.ts) on an empty design. Everything in it but the person's words
 * and the language they are answered in is the same for everybody, so the build works it out once (firstStep.build.ts):
 * the home of a slow phone can then ask it with a few KB of code, instead of the whole Assistant and the kernel.
 */
import { currentLanguageName } from "../../i18n";
import type { ChatRequest } from "./llm";
import { plainRules } from "./plain";

export interface FirstStep {
  /** The system prompt up to the rules for the answer; `server`: for a signed-in person's design. */
  system: { guest: string; server: string };
  /** What follows the person's words. */
  after: string;
  tools: ChatRequest["tools"];
}

export function firstStep(f: FirstStep, words: string, server: boolean): Pick<ChatRequest, "messages" | "tools" | "effort"> {
  return {
    messages: [
      { role: "system", content: `${server ? f.system.server : f.system.guest}\n\n${plainRules(currentLanguageName())}` },
      { role: "user", content: words + f.after },
    ],
    tools: f.tools,
    effort: "low",
  };
}
