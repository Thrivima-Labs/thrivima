/**
 * The design on a phone's simple view (docs/design/mobile-chat.md §7): the canvas has no buttons and no tools, so this
 * keeps the design framed in the room the chat leaves, gives it its first look when it is finished, and hands the chat
 * what the buttons by the thumb do (ai/phoneChat.ts PhoneDesign). PartStudio calls it; off the simple view it does nothing.
 */
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type FileSent, offerPhoneDesign, notePhoneDesignTurned, phoneChatCover, type PhoneDesign, subscribePhoneChatCover } from "../ai/phoneChat";
import type { DocSession } from "../doc/session";
import { phrase } from "../i18n";
import { MIME, safeFileName } from "../tabs/exports";
import { Button } from "../ui";
import { freeRoom, strayed } from "../viewport/phoneFraming";
import { download } from "../viewport/renderImage";
import type { ViewportHandle } from "../viewport/types";
import { canMeshExport, partFilesArchive } from "./exportBody";
import type { RegenBody } from "./regen";

/** How long the finished design takes to come up. The camera is still all that time: only the design arrives. */
const ARRIVE_MS = 400;
/** Further than this (px) a press on the canvas is a turn, not a tap. */
const TURN_PX = 8;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const PNG = "image/png";

/** The phone's own share sheet takes such a file: a picture on Android and iPhones, on most computers nothing. */
function shares(name: string, type: string): boolean {
  try {
    return typeof navigator.share === "function" && !!navigator.canShare?.({ files: [new File([""], name, { type })] });
  } catch {
    return false;
  }
}

/** Set once this browser would not share a print file after saying that it can: Chrome's own list of file types has none for printing. */
let printFilesRefused = false;

/**
 * Hands the print file to the phone's share sheet, so it goes to the shop as any other file does; where that takes no
 * such file, into the downloads, from where a messenger can attach it.
 */
export async function givePrintFile(file: File): Promise<FileSent> {
  if (!printFilesRefused && shares(file.name, file.type)) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "closed";
      printFilesRefused = true;
    }
  }
  download(file, file.name);
  return "saved";
}

export interface SimpleDesignInput {
  /** The simple view, with nothing else (a sketch, a dialog) using the canvas. */
  on: boolean;
  tabId: string;
  /** What the person calls it: their files take this name. */
  name: string;
  viewport: RefObject<ViewportHandle | null>;
  canvas: RefObject<HTMLDivElement | null>;
  state: PhoneDesign["state"];
  /** The parts as they are drawn, for files. */
  parts: readonly RegenBody[];
  partName: (b: RegenBody) => string;
  /** The rebuild that is drawn now: another one is another shape. */
  drawn: unknown;
  canSave: boolean;
  session: Pick<DocSession, "undo" | "redo" | "canRedo">;
  /** Draws it again after it could not be. */
  again: () => void;
  /** The open chat covers the lower part of the canvas. */
  chatOpen: boolean;
}

export interface SimpleDesignUse {
  /** "See all of it", over the canvas; null while all of it is there. */
  overlay: ReactNode;
  /** The Viewport framed everything (its double tap, or this). */
  onFit: () => void;
  /** The Assistant finished the first version of this design. */
  firstLook: () => void;
}

export function useSimpleDesign(i: SimpleDesignInput): SimpleDesignUse {
  const latest = useRef(i);
  latest.current = i;
  // Zoomed or moved with two fingers (or a wheel) since it was last framed: from then on it is where the person put it.
  const byHand = useRef(false);
  const lookUntil = useRef(0);
  const [away, setAway] = useState<{ right: number; bottom: number } | null>(null);

  const roomNow = useCallback(() => {
    const r = latest.current.canvas.current?.getBoundingClientRect();
    return r ? { canvas: r, room: freeRoom(r, phoneChatCover()) } : null;
  }, []);
  const onFit = useCallback(() => {
    byHand.current = false;
    setAway(null);
  }, []);
  /** Says whether the design got away, and where the way back stands: in the middle of the free room's foot. */
  const look = useCallback(() => {
    const at = roomNow();
    const box = latest.current.viewport.current?.screenBox?.();
    setAway((was) => {
      if (!at || !box || !byHand.current || !strayed(box, at.room)) return null;
      const next = { right: Math.round(at.canvas.right - at.room.right), bottom: Math.round(at.canvas.bottom - at.room.bottom) };
      return was && was.right === next.right && was.bottom === next.bottom ? was : next;
    });
  }, [roomNow]);

  // ------------------------------------------------------------- fingers, and the room around the design
  const { on } = i;
  const fingers = useRef(new Map<number, { x: number; y: number; turned: boolean }>());
  const reframe = useRef<(ms?: number) => void>(() => undefined);
  useEffect(() => {
    const host = i.canvas.current;
    if (!on || !host) return;
    const down = fingers.current;
    let timer = 0;
    reframe.current = (ms = 80) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const v = latest.current.viewport.current;
        // Never under a finger, nor in the middle of the first look: a moment later.
        const wait = lookUntil.current - performance.now();
        if (down.size || wait > 0) return reframe.current(down.size ? 600 : wait + 40);
        if (!v?.screenBox?.()) return;
        if (byHand.current) look();
        else v.fit();
      }, ms);
    };
    const onCanvas = (e: Event) => e.target instanceof HTMLCanvasElement;
    const press = (e: PointerEvent) => {
      if (onCanvas(e)) down.set(e.pointerId, { x: e.clientX, y: e.clientY, turned: false });
    };
    const move = (e: PointerEvent) => {
      const f = down.get(e.pointerId);
      if (!f) return;
      if (down.size > 1) byHand.current = true;
      if (f.turned || Math.hypot(e.clientX - f.x, e.clientY - f.y) < TURN_PX) return;
      f.turned = true;
      notePhoneDesignTurned();
    };
    const lift = (e: PointerEvent) => {
      if (down.delete(e.pointerId) && !down.size) setTimeout(look, 60);
    };
    const wheel = (e: Event) => {
      if (!onCanvas(e)) return;
      byHand.current = true;
      notePhoneDesignTurned();
      setTimeout(look, 60);
    };
    host.addEventListener("pointerdown", press, true);
    host.addEventListener("pointermove", move, true);
    host.addEventListener("pointerup", lift, true);
    host.addEventListener("pointercancel", lift, true);
    host.addEventListener("wheel", wheel, { capture: true, passive: true });
    const offCover = subscribePhoneChatCover(() => reframe.current());
    const ro = new ResizeObserver(() => reframe.current());
    ro.observe(host);
    return () => {
      clearTimeout(timer);
      reframe.current = () => undefined;
      down.clear();
      host.removeEventListener("pointerdown", press, true);
      host.removeEventListener("pointermove", move, true);
      host.removeEventListener("pointerup", lift, true);
      host.removeEventListener("pointercancel", lift, true);
      host.removeEventListener("wheel", wheel, true);
      offCover();
      ro.disconnect();
      setAway(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, look]);

  // The open chat takes the lower half: the design is framed above it, and goes back to how the person had it.
  const before = useRef<ReturnType<ViewportHandle["getCamera"]> | null>(null);
  useEffect(() => {
    if (!on) return;
    const v = latest.current.viewport.current;
    if (i.chatOpen) {
      before.current = byHand.current ? v?.getCamera() ?? null : null;
      byHand.current = false;
    } else if (before.current && !byHand.current) {
      v?.setCamera(before.current, true);
      before.current = null;
      byHand.current = true;
    }
    reframe.current();
  }, [on, i.chatOpen]);

  // While it is being changed the camera stays, so growing is seen as growing; it follows only what leaves the room.
  const was = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!on) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const old = was.current;
        was.current = null;
        if (old) {
          old.classList.add("is-going");
          setTimeout(() => old.remove(), 200);
        }
        const at = roomNow();
        const box = latest.current.viewport.current?.screenBox?.();
        // Taken back or put back at a tap: the design that is there now is framed like any other.
        if (at && box && !byHand.current && (old || strayed(box, at.room, 0))) reframe.current(0);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [on, i.drawn, roomNow]);

  // ------------------------------------------------------------- the finished moment
  const firstLook = useCallback(() => {
    const { canvas, viewport } = latest.current;
    const host = canvas.current;
    if (!host || !latest.current.on) return;
    // Unseen until it stands in its place: it would flash at the empty screen's camera first.
    host.classList.add("is-hidden-yet");
    const from = performance.now();
    lookUntil.current = Infinity;
    let cover = "", steady = from;
    const wait = () => {
      const v = viewport.current;
      const now = performance.now();
      const late = now - from > 4000;
      // The card and Save come in together with it (phone.css), and it is framed above them: so they are there, unseen,
      // and their height has stopped changing.
      const c = JSON.stringify(phoneChatCover());
      if (c !== cover) (cover = c), (steady = now);
      if (!late && (now - from < 160 || now - steady < 120 || !v?.screenBox?.())) return void requestAnimationFrame(wait);
      byHand.current = false;
      lookUntil.current = now + (still() ? 0 : ARRIVE_MS);
      v?.present?.({ turn: 0, ms: 0 });
      host.classList.remove("is-hidden-yet");
      if (late) return;
      host.classList.add("is-arriving");
      setTimeout(() => host.classList.remove("is-arriving"), ARRIVE_MS);
      navigator.vibrate?.(15);
    };
    requestAnimationFrame(wait);
  }, []);

  // ------------------------------------------------------------- what the chat's buttons do
  const canRedo = i.session.canRedo();
  const offered = useMemo((): Omit<PhoneDesign, "state" | "canSave" | "canRedo"> => {
    const fileName = () => safeFileName(latest.current.name.trim(), "My design");
    const picture = async () => {
      const shot = await latest.current.viewport.current?.renderImage?.({ whole: true, scale: 3 });
      if (!shot) throw new Error("There is no view to picture.");
      return shot.blob;
    };
    /** The picture there now fades out over the one that replaces it. */
    const fade = () => {
      const host = latest.current.canvas.current;
      const snap = still() ? null : latest.current.viewport.current?.snapshot?.();
      if (!host || !snap) return;
      was.current?.remove();
      snap.className = "ps-was";
      snap.setAttribute("aria-hidden", "true");
      host.append(snap);
      was.current = snap;
      // The rebuild may be slow, or fail: a picture of the past must not stay over the design.
      setTimeout(() => snap.remove(), 6000);
      host.addEventListener("pointerdown", () => snap.remove(), { once: true, capture: true });
    };
    return {
      saveFile: async () => {
        const parts = latest.current.parts.filter(canMeshExport);
        if (!parts.length) return "failed";
        // Always a 3MF: it keeps several parts apart and says its sizes in millimetres, an STL does neither, and one
        // button must not give this kind today and that kind tomorrow. The file has the design's name: "Part 1" says
        // nothing in a phone's downloads.
        const { data, mime, ext } = partFilesArchive(parts.map((b) => ({ name: parts.length === 1 ? fileName() : latest.current.partName(b), count: 1, mesh: b })), "3mf");
        return givePrintFile(new File([data as BlobPart], `${fileName()}.${ext}`, { type: mime }));
      },
      sharesFile: shares("a.3mf", MIME.threeMf),
      savePicture: async () => {
        download(await picture(), `${fileName()}.png`);
        return true;
      },
      sharePicture: !shares("a.png", PNG) ? null : async () => {
        const file = new File([await picture()], `${fileName()}.png`, { type: PNG });
        await navigator.share({ files: [file], title: latest.current.name });
        return true;
      },
      undo: () => {
        fade();
        latest.current.session.undo();
      },
      redo: () => {
        fade();
        latest.current.session.redo();
      },
      again: () => latest.current.again(),
    };
  }, []);
  useEffect(() => (on ? offerPhoneDesign(i.tabId, { ...offered, state: i.state, canSave: i.canSave, canRedo }) : undefined), [on, i.tabId, offered, i.state, i.canSave, canRedo]);

  return {
    overlay: on && away ? (
      <div className="ps-see-all" style={away}>
        <Button variant="secondary" onClick={() => i.viewport.current?.fit()}>{phrase("See all of it")}</Button>
      </div>
    ) : null,
    onFit,
    firstLook,
  };
}
