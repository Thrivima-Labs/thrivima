/**
 * Requests the home page leaves for the document page it opens, answered
 * once there. D-14: "New document" makes "Untitled document" at once and
 * opens it with the name ready to type over; a card's Share opens the
 * document with its Share panel. sessionStorage, so a reload or another
 * window does not ask again.
 */
import { PHONE_QUERY } from "../ui/lib/media";

const key = (id: string) => `graphicad.nameEdit.${id}`;
const shareKey = (id: string) => `graphicad.share.${id}`;

export function requestShare(id: string) {
  try {
    sessionStorage.setItem(shareKey(id), "1");
  } catch {
    /* Share stays in the header */
  }
}

/** Reads and clears the request: opening Share twice would be harmless, but a reload should not. */
export function takeShareRequest(id: string): boolean {
  try {
    const asked = sessionStorage.getItem(shareKey(id)) === "1";
    sessionStorage.removeItem(shareKey(id));
    return asked;
  } catch {
    return false;
  }
}

/**
 * Asks the new document to open with its name field editing; returns whether it asked. Not on a
 * phone: the field would raise the keyboard over the new Component, whose chat bar should be the
 * first thing there (docs/design/mobile-chat.md §4.8).
 */
export function requestNameEdit(id: string): boolean {
  if (typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches) return false;
  try {
    sessionStorage.setItem(key(id), "1");
    return true;
  } catch {
    /* the name simply opens closed */
    return false;
  }
}

export function hasNameEditRequest(id: string): boolean {
  try {
    return sessionStorage.getItem(key(id)) === "1";
  } catch {
    return false;
  }
}

/** Separate from the read: React may run a state initializer twice in development. */
export function clearNameEditRequest(id: string) {
  try {
    sessionStorage.removeItem(key(id));
  } catch {
    /* nothing to clear */
  }
}
