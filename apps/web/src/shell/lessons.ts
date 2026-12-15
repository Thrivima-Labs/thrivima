/**
 * Starting a lesson (SH-2, plan M3 task 8): a new document made from the
 * lesson's template, opened on the lesson's tab with its checklist attached.
 * Local mode keeps it in this browser; server mode creates it through the
 * API, so the lesson document is a real one: versioned, shareable, in Recent.
 */
import type { Me } from "../api/types";
import type { LessonMeta as Lesson } from "../learn/content";
import { attachLesson } from "../learn/lessonRun";
import { friendlyError, toast } from "../ui";
import { newDocument, newSingleTabDocument, saveNewLocalDoc } from "./local/localDocs";
import { createServerDocument, createServerSample, type ServerTemplate, tabOfKind } from "./server/docs";

/** The template a lesson starts from: the sample, or a document with just the lesson's tab. */
export function lessonTemplate(l: Lesson): ServerTemplate | "sample" {
  return l.start === "sample" ? "sample" : l.tab;
}

export const lessonDocName = (l: Lesson) => `Lesson: ${l.title}`;

/**
 * A caution for a lesson in this mode, or null. Local mode builds no Part
 * Component geometry: the sketch steps work, the solid never appears. Onboarding
 * never sends anyone there in local mode; Learn says so before they start.
 */
export function lessonNote(l: Lesson, mode: "local" | "server"): string | null {
  return mode === "local" && l.needsServer ? "Without a Thrivima server you can practise the sketch steps, but no solid appears." : null;
}

/** Whether a lesson works fully in this mode. */
export const lessonFitsMode = (l: Lesson, mode: "local" | "server") => !(mode === "local" && l.needsServer);

export function startLocalLesson(l: Lesson, go: (path: string) => void): void {
  const name = lessonDocName(l);
  const d = lessonTemplate(l) === "sample" ? newDocument(name, true) : newSingleTabDocument(name, l.tab);
  const id = saveNewLocalDoc(d);
  attachLesson(id, l.id);
  const tab = Object.values(d.tabs).find((t) => t.kind.type === l.tab);
  go(`d/${id}${tab ? `/${tab.id}` : ""}`);
}

let account: Me | null = null;

/** The signed-in account lessons are made for in server mode; null in local mode or signed out. */
export function setLessonAccount(me: Me | null): void {
  account = me;
}

/** Starts a lesson in a new document in whichever mode the app is in. */
export async function startLesson(l: Lesson, go: (path: string) => void): Promise<void> {
  if (account) await startServerLesson(account, l, go);
  else startLocalLesson(l, go);
}

export async function startServerLesson(me: Me, l: Lesson, go: (path: string) => void): Promise<void> {
  try {
    const name = lessonDocName(l);
    const template = lessonTemplate(l);
    const made = template === "sample" ? await createServerSample(me, { name }) : await createServerDocument(me, { name, template });
    const tab = made.tabId ?? (await tabOfKind(made.id, l.tab));
    attachLesson(made.id, l.id);
    go(`d/${made.id}/main${tab ? `/${tab}` : ""}`);
  } catch (e) {
    toast({ tone: "danger", title: "Couldn't start the lesson", description: friendlyError(e) });
  }
}
