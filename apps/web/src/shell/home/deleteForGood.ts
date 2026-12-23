/**
 * Deletes a guest's design for good, with what was said about it: its chats are kept in this browser too, and someone
 * who shares the phone should not find the words of a design its maker chose to be rid of. Words typed and not sent go too.
 */
import type { HomeDoc, HomeSource } from "./types";

/** Whether a stored chat (ai/agent/chats.ts: `<doc>:<tab>`, `asm:<doc>:<tab>`, `doc:<doc>`, each with `~<chat>` or not) is about this design. */
export const isAbout = (item: string, docId: string): boolean => item.replace(/^(?:asm|doc):/, "").split(/[:~]/)[0] === docId;

const LISTS = ["graphicad.ai.chats.", "graphicad.ai.openChat.", "graphicad.phone.draft."];

/** The returned function puts all of it back: the full view offers Undo for a moment. */
export async function deleteForGood(source: Pick<HomeSource, "deleteForever">, d: HomeDoc): Promise<() => void> {
  const undo = await source.deleteForever?.(d);
  const { CONVERSATION_PREFIX: CHATS, dropConversation } = await import("../../ai/agent/conversation");
  const gone: { store: Storage; key: string; value: string }[] = [];
  /** Out of the storage, and a chat out of the page's memory as well. */
  const remove = (store: Storage, key: string) => (key.startsWith(CHATS) ? dropConversation(key.slice(CHATS.length)) : store.removeItem(key));
  try {
    for (const store of [localStorage, sessionStorage]) {
      for (const key of Array.from({ length: store.length }, (_, i) => store.key(i) ?? "")) {
        const prefix = [CHATS, ...LISTS].find((p) => key.startsWith(p));
        if (!prefix || !isAbout(key.slice(prefix.length), d.id)) continue;
        gone.push({ store, key, value: store.getItem(key) ?? "" });
        remove(store, key);
      }
    }
  } catch {
    /* storage off: nothing was kept */
  }
  return () => {
    undo?.();
    for (const { store, key, value } of gone) {
      try {
        remove(store, key);
        store.setItem(key, value);
      } catch {
        /* storage full: the design itself is back */
      }
    }
  };
}
