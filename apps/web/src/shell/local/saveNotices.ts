/**
 * What a guest is told about how their design is kept in this browser (doc/session.ts, LocalSession): that another tab
 * changed it, and that there is no room left. Both used to happen in silence, and work was gone without a word.
 */
import type { LocalSession, SaveRoom } from "../../doc/session";
import { dismissToast, toast } from "../../ui";

/** Whole sentences, for whoever translates them (i18n/phrases). */
const FULL = {
  phone: { guest: "This phone is full. Sign up free to keep your designs.", local: "This phone is full. Delete a design you don't need." },
  other: { guest: "This browser is full. Sign up free to keep your designs.", local: "This browser is full. Delete a design you don't need." },
};

type Kept = Pick<LocalSession, "behind" | "room" | "showNewest" | "subscribe">;

/** Watches `session` until the returned function is called. `signUp`: null where there is no account to have. */
export function saveNotices(session: Kept, { phone, signUp }: { phone: boolean; signUp: (() => void) | null }): () => void {
  let changed: number | null = null;
  let full: number | null = null;
  let room: SaveRoom = "enough";
  const drop = (id: number | null) => {
    if (id !== null) dismissToast(id);
    return null;
  };

  const lookForNewer = () => {
    if (!session.behind()) changed = drop(changed);
    // It stays until it is answered: what is on the screen is old for as long.
    else changed ??= toast({ title: "This design changed in another tab.", action: { label: "Show the newest", run: () => session.showNewest() }, duration: Infinity });
  };
  const lookForRoom = () => {
    const now = session.room();
    if (now === room) return;
    room = now;
    full = drop(full);
    if (now === "enough") return;
    full = toast({
      tone: "warning",
      title: FULL[phone ? "phone" : "other"][signUp ? "guest" : "local"],
      // With "little" all of the design is saved still, and signing up takes it along as it is.
      ...(now === "none" ? { description: "Your last change isn't saved." } : {}),
      ...(signUp ? { action: { label: "Sign up free", run: signUp } } : {}),
      duration: Infinity,
    });
  };
  const onSession = () => {
    // An edit made here went on top of the newest, so there is nothing left to show.
    if (changed !== null) lookForNewer();
    lookForRoom();
  };
  // A phone puts the tab one is not looking at to sleep, and it may never hear of the save: it looks when it is back.
  const onVisible = () => {
    if (!document.hidden) lookForNewer();
  };

  const unsubscribe = session.subscribe(onSession);
  window.addEventListener("storage", lookForNewer);
  document.addEventListener("visibilitychange", onVisible);
  onSession();
  return () => {
    unsubscribe();
    window.removeEventListener("storage", lookForNewer);
    document.removeEventListener("visibilitychange", onVisible);
    changed = drop(changed);
    full = drop(full);
  };
}
