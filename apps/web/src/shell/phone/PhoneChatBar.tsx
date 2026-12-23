/**
 * The chat bar of the phone layout (docs/design/mobile-chat.md §3.1, §4.1):
 * the open element's one AgentPanel at the bottom of the screen, as a
 * composer row or, expanded, a sheet over the lower canvas (at the right on a
 * phone on its side). DocumentShell mounts it on usePhone(), and DockHost
 * leaves the Assistant to it there.
 *
 * Collapse, expand, suppression and rotation change only classes and
 * attributes, never the tree around def.render(), so the panel (its draft,
 * Talk, its runs) is never remounted. The in-flow box keeps one height in
 * every state, so the canvas does not resize when the chat opens or closes;
 * what the chat draws over the canvas is published as the cover instead.
 */
import { phrase } from "../../i18n";
import { RotateCw, Sparkles } from "lucide-react";
import { Component, type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PHONE_CHAT_HIDE_ATTR, PhoneChatContext, type PhoneChatLayout, setPhoneChatCover } from "../../ai/phoneChat";
import { Button, PHONE_LANDSCAPE_QUERY, useDock, useDockStore, useMediaQuery, useTablet } from "../../ui";
import { announceSheet, onOtherSheet } from "../../ui/dock/sheets";
import { useBackCloses } from "./back";
import { dragSnap, drawerSwipeDismiss, reachAbove, unionRect } from "./chatModel";
import { ToolsButton, ToolsSheet } from "./ToolsSheet";
import "./phone.css";

/** A render error in the lazy panel (a stale chunk after a deploy) costs the chat, not the page. */
class ChatBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// When the person last pressed or typed: an expand that follows one is theirs, and moves focus into the chat.
let lastInput = -Infinity;
// "Ask the assistant in …" opens another element first, whose Assistant registers once it has loaded: a longer wait.
let askedAt = -Infinity;
const noteInput = () => {
  lastInput = performance.now();
};
const IOS = typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

export interface PhoneChatBarProps {
  /** The open element's kind: what Tools lists. */
  kind: string | undefined;
  /** Where "Ask the assistant in …" goes from an element without an Assistant; null when the document has no Component. */
  ask: { id: string; name: string } | null;
  onAsk: (tabId: string) => void;
  /** The open element registers its Assistant once it has loaded: until then a quiet row, not "Ask the assistant in …". */
  pending: boolean;
  readOnlyReason?: string;
  /** The phone's simple view: the message box alone, without Tools. */
  simple?: boolean;
}

export function PhoneChatBar({ kind, ask, onAsk, pending, readOnlyReason, simple = false }: PhoneChatBarProps) {
  const store = useDockStore();
  const dock = useDock();
  const def = store?.get("assistant") ?? null;
  const [suppressed, setSuppressed] = useState(false);
  // Asked for while the bar is hidden (a run's question, the palette, Ask AI about this…), the chat stays closed
  // until the bar is back: open but hidden, it would still take Back and close the other sheets.
  const asked = !!def && dock.active === "assistant";
  const expanded = asked && !suppressed;
  const landscape = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const tablet = useTablet();
  const floating = landscape || tablet;
  const [snap, setSnap] = useState<"half" | "full">("half");
  const [tools, setTools] = useState(false);
  const box = useRef<HTMLElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const toolsButton = useRef<HTMLButtonElement>(null);
  // An open that waited out a suppression was asked for before the bar hid: the moment it lands is not the
  // person's last input, so the focus rule reads how it was asked (store.focusRequest) instead.
  const waited = useRef(false);
  if (!asked) waited.current = false;
  else if (suppressed) waited.current = true;

  const expand = useCallback(
    (how: "user" | "auto" = "user") => {
      if (!store) return;
      if (how === "user") return store.open("assistant");
      // Already open, or waiting for the bar: a person's open (and its focus) is not turned into the panel's own.
      if (store.active === "assistant") return;
      store.open("assistant");
      store.focusRequest = null;
    },
    [store],
  );
  const collapse = useCallback(() => {
    if (store?.active === "assistant") store.close();
  }, [store]);
  const lead = useMemo(() => (simple ? null : <ToolsButton ref={toolsButton} open={tools} onClick={() => setTools((o) => !o)} />), [tools, simple]);
  const ctx = useMemo<PhoneChatLayout>(() => ({ expanded, expand, collapse, suppressed, simple, lead }), [expanded, expand, collapse, suppressed, simple, lead]);
  useEffect(() => {
    if (simple) setTools(false);
  }, [simple]);
  const closeTools = useCallback((back: boolean) => {
    setTools(false);
    if (back) requestAnimationFrame(() => toolsButton.current?.focus({ preventScroll: true }));
  }, []);

  // The bar gives the bottom of the screen to a sketch, a feature dialog or the number keypad: hidden, still mounted.
  useEffect(() => {
    const doc = box.current?.closest(".sh-doc");
    if (!doc) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setSuppressed(!!doc.querySelector(`[${PHONE_CHAT_HIDE_ATTR}], .ui-floating, .ui-keypad`));
    };
    const mo = new MutationObserver(() => {
      frame ||= requestAnimationFrame(check);
    });
    mo.observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: [PHONE_CHAT_HIDE_ATTR] });
    check();
    return () => {
      mo.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  useEffect(() => {
    if (!suppressed) return;
    collapse();
    setTools(false);
  }, [suppressed, collapse]);

  // The in-flow height, for the sheets, toasts and cards that sit on the bar (mobile.css). Toasts live outside .sh-doc, so :root.
  // On its side and on tablets the bar is a fixed floating pill and takes no in-flow height.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const root = document.documentElement.style;
    const write = () => root.setProperty("--ui-chat-h", `${getComputedStyle(el).position === "fixed" ? 0 : Math.round(el.getBoundingClientRect().height)}px`);
    const ro = new ResizeObserver(write);
    ro.observe(el);
    write();
    return () => {
      ro.disconnect();
      root.removeProperty("--ui-chat-h");
    };
  }, [floating]);

  // The cover: the expanded sheet (or the floating pill on landscape phones / tablets) and whatever grows up from the bar over the canvas.
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    let frame = 0;
    const watched = new Set<Element>();
    const ro = new ResizeObserver(() => schedule());
    const measure = () => {
      frame = 0;
      const now = new Set(el.querySelectorAll(".ai-phone-overlay"));
      for (const o of now) if (!watched.has(o)) watched.add(o), ro.observe(o);
      for (const o of watched) if (!now.has(o)) watched.delete(o), ro.unobserve(o);
      // Only what reaches above the bar covers the canvas: the message box itself sits in the bar's own row.
      const top = floating ? Infinity : (box.current?.getBoundingClientRect().top ?? Infinity);
      const boxes = suppressed ? [] : [...now].map((o) => o.getBoundingClientRect()).filter((r) => r.top < top - 0.5);
      // The cards that stand on the bar (tour, lesson, bug-report pill; mobile.css --ui-chat-clear) stand on this too.
      // Expanded, the chat is a sheet, which they stay under like any other; when floating they sit beside the pill.
      document.documentElement.style.setProperty("--ui-chat-cover-h", `${expanded || floating ? 0 : reachAbove(boxes, top)}px`);
      // Expanded (and the floating pill on landscape phones / tablets) the layer is out of flow, over the canvas.
      // Where it will stand, not where it is on its way up or under a finger: the design is framed above it once.
      if (!suppressed && (expanded || floating)) {
        const r = el.getBoundingClientRect();
        const moved = getComputedStyle(el).transform;
        const dy = moved && moved !== "none" ? new DOMMatrixReadOnly(moved).m42 : 0;
        boxes.push(new DOMRect(r.left, r.top - dy, r.width, r.height));
      }
      setPhoneChatCover(unionRect(boxes));
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    const mo = new MutationObserver(schedule);
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-kb"] });
    ro.observe(el);
    addEventListener("resize", schedule);
    measure();
    return () => {
      ro.disconnect();
      mo.disconnect();
      removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      setPhoneChatCover(null);
      document.documentElement.style.removeProperty("--ui-chat-cover-h");
    };
  }, [expanded, snap, suppressed, floating]);

  useEffect(() => {
    addEventListener("pointerdown", noteInput, true);
    addEventListener("keydown", noteInput, true);
    return () => {
      removeEventListener("pointerdown", noteInput, true);
      removeEventListener("keydown", noteInput, true);
    };
  }, []);

  // Expanded, the chat is one of the phone's sheets: it says so, and gives way to the next one.
  const was = useRef(expanded);
  useLayoutEffect(() => {
    if (was.current === expanded) return;
    was.current = expanded;
    const el = layer.current;
    if (expanded) {
      announceSheet("phone-chat", "sheet");
      const now = performance.now();
      const late = waited.current;
      waited.current = false;
      // focusRequest is null after the panel's own open ("auto"): that one never takes focus.
      const theirs = store?.focusRequest === "assistant" && (late || now - lastInput < 1000 || now - askedAt < 15000);
      askedAt = -Infinity;
      if (store) store.focusRequest = null;
      if (!theirs || !el) return;
      // The heading, never the message box: the keyboard would cover the chat that just opened.
      const heading = () => el.querySelector<HTMLElement>("[data-phone-chat-heading]");
      const h = heading();
      (h ?? el).focus({ preventScroll: true });
      if (h) return;
      // The panel's code may still be loading (an Ask from another element): on to its heading when it comes, unless focus moved on.
      const mo = new MutationObserver(() => {
        const found = heading();
        if (!found) return;
        mo.disconnect();
        if (document.activeElement === el) found.focus({ preventScroll: true });
      });
      mo.observe(el, { childList: true, subtree: true });
      setTimeout(() => mo.disconnect(), 5000);
      return;
    }
    setSnap("half");
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body || (el?.contains(a) && !a.getClientRects().length))
      el?.querySelector<HTMLElement>('[data-phone-chat-toggle], button[aria-label="Show chat"]')?.focus({ preventScroll: true });
  });
  useEffect(() => (expanded ? onOtherSheet("phone-chat", collapse) : undefined), [expanded, collapse]);
  useBackCloses(expanded, collapse);

  // ---------------------------------------------------------------- sheet slide & handle gestures
  // Supports dragging from:
  //  1) The top grabber handle (always, up or down)
  //  2) Non-interactive areas of the Assistant header bar (.ai-toolbar) and model bar (.ai-phone-model)
  //  3) Scroll-top handoff inside the chat body when pulling downward with every scrollable ancestor at scrollTop <= 1
  //  4) Horizontal swipe-right on the header when floating at the right (landscape phone / tablet)
  const drag = useRef<{
    kind: "handle" | "sheet" | "drawer";
    pointerId: number | null;
    startX: number;
    startY: number;
    startH: number;
    startW: number;
    startSnap: "half" | "full";
    avail: number;
    last: { t: number; x: number; y: number }[];
    active: boolean;
    lockedScroll: boolean;
    fromScrollBody: boolean;
  } | null>(null);
  const dragged = useRef(false);

  const isInteractiveTarget = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    !!target.closest("button, a, input, textarea, select, option, label, [role='button'], [role='menuitem'], [role='slider'], [contenteditable='true']");

  const isScrollAtTop = (target: EventTarget | null, root: HTMLElement): boolean => {
    let cur = target instanceof Element ? target : null;
    while (cur && cur !== root) {
      if (cur.scrollHeight > cur.clientHeight + 2) {
        const oy = getComputedStyle(cur).overflowY;
        if ((oy === "auto" || oy === "scroll" || oy === "overlay") && cur.scrollTop > 1) return false;
      }
      cur = cur.parentElement;
    }
    return true;
  };

  const applyVerticalDrag = (el: HTMLElement, d: NonNullable<typeof drag.current>, clientY: number) => {
    const dy = clientY - d.startY;
    const effectiveH = Math.max(0, d.startH - dy);
    el.classList.add("is-dragging");
    if (dy <= 0) {
      // Dragging upward: grow sheet cleanly up to available room.
      el.style.transform = "";
      el.style.height = `${Math.min(d.avail, effectiveH)}px`;
    } else if (d.startSnap === "half") {
      // Pulling down from half: glide the whole sheet smoothly downward on the GPU compositor (zero reflow).
      el.style.height = "";
      el.style.transform = `translateY(${dy}px)`;
    } else {
      // Pulling down from full: shrink down toward half height, then glide smoothly off the bottom.
      const halfFloor = Math.min(d.startH, Math.max(260, Math.round(d.avail * 0.56)));
      if (effectiveH >= halfFloor) {
        el.style.transform = "";
        el.style.height = `${effectiveH}px`;
      } else {
        el.style.height = `${halfFloor}px`;
        el.style.transform = `translateY(${halfFloor - effectiveH}px)`;
      }
    }
  };

  const commitDrag = (el: HTMLElement, d: NonNullable<typeof drag.current>) => {
    el.classList.remove("is-dragging");
    el.style.height = "";
    el.style.transform = "";
    if (!d.active) return;
    const a = d.last[0];
    const b = d.last[d.last.length - 1];
    const dt = a && b && b.t > a.t ? b.t - a.t : 0;
    if (d.kind === "drawer") {
      const dx = (b?.x ?? d.startX) - d.startX;
      const vx = dt > 0 ? (b.x - a.x) / dt : 0;
      if (drawerSwipeDismiss(dx, vx, d.startW)) collapse();
      return;
    }
    const dy = (b?.y ?? d.startY) - d.startY;
    const effectiveH = Math.max(0, d.startH - dy);
    const vy = dt > 0 ? (b.y - a.y) / dt : 0;
    const next = dragSnap(effectiveH, vy, d.avail, { height: d.startH, snap: d.startSnap });
    if (next === "bar") collapse();
    else setSnap(next);
  };

  const startDrag = (kind: "handle" | "sheet" | "drawer", pointerId: number | null, x: number, y: number, timeStamp: number, fromScrollBody = false) => {
    const el = layer.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    // The simple view's half sheet is only as tall as its messages, so its max-height is not the room a drag has.
    const maxH = simple ? rect.bottom - (document.querySelector(".sh-doc > .sh-header")?.getBoundingClientRect().bottom ?? 0) : parseFloat(getComputedStyle(el).maxHeight);
    drag.current = {
      kind,
      pointerId,
      startX: x,
      startY: y,
      startH: rect.height,
      startW: rect.width,
      startSnap: snap,
      avail: Number.isFinite(maxH) && maxH > 0 ? maxH : innerHeight,
      last: [{ t: timeStamp, x, y }],
      active: false,
      lockedScroll: false,
      fromScrollBody,
    };
  };

  const onHandlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !layer.current || !expanded || floating) return;
    e.stopPropagation();
    dragged.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    startDrag("handle", e.pointerId, e.clientX, e.clientY, e.timeStamp);
  };
  const onHandlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    const el = layer.current;
    if (!d || d.kind !== "handle" || d.pointerId !== e.pointerId || !el) return;
    if (!d.active && Math.abs(e.clientY - d.startY) < 4) return;
    d.active = true;
    dragged.current = true;
    applyVerticalDrag(el, d, e.clientY);
    d.last = [...d.last.slice(-4), { t: e.timeStamp, x: e.clientX, y: e.clientY }];
  };
  const onHandlePointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    const el = layer.current;
    if (!d || d.kind !== "handle" || d.pointerId !== e.pointerId) return;
    drag.current = null;
    if (el) commitDrag(el, d);
  };

  // Pointer drag on the Assistant header bar (.ai-toolbar / .ai-phone-model non-interactive zones)
  // works smoothly with both mouse/pen and touch (since .ai-toolbar has touch-action: none when expanded).
  const onLayerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!expanded || e.button !== 0 || drag.current) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest(".phone-chat-handle")) return;
    const inHeader = !!target.closest(".ai-toolbar, .ai-phone-model");
    if (!inHeader || isInteractiveTarget(target)) return;
    dragged.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    startDrag(floating ? "drawer" : "sheet", e.pointerId, e.clientX, e.clientY, e.timeStamp);
  };
  const onLayerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = layer.current;
    if (!d || d.pointerId !== e.pointerId || d.kind === "handle" || !el) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (d.kind === "drawer") {
      if (!d.active) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          drag.current = null;
          return;
        }
        if (dx < 8) return;
        d.active = true;
      }
      el.classList.add("is-dragging");
      el.style.transform = `translateX(${Math.max(0, dx)}px)`;
      d.last = [...d.last.slice(-4), { t: e.timeStamp, x: e.clientX, y: e.clientY }];
      return;
    }
    if (!d.active) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        drag.current = null;
        return;
      }
      if (Math.abs(dy) < 6) return;
      d.active = true;
    }
    applyVerticalDrag(el, d, e.clientY);
    d.last = [...d.last.slice(-4), { t: e.timeStamp, x: e.clientX, y: e.clientY }];
  };
  const onLayerPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = layer.current;
    if (!d || d.pointerId !== e.pointerId || d.kind === "handle") return;
    drag.current = null;
    if (el) commitDrag(el, d);
  };

  // Native non-passive touch listener for smooth scroll-top pull-down anywhere in the chat sheet body!
  // On iOS Safari and Android Chrome, only a non-passive touchmove listener can take over a downward
  // drag once a scrollable chat list reaches scrollTop === 0.
  useEffect(() => {
    const el = layer.current;
    if (!el || !expanded || floating) return;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || drag.current) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".phone-chat-handle, .ai-toolbar, .ai-phone-model, .ai-phone-dock")) return;
      if (target.closest("input, textarea, select, [role='slider'], [contenteditable='true']")) return;
      if (!isScrollAtTop(target, el)) return;
      const t = e.touches[0];
      startDrag("sheet", null, t.clientX, t.clientY, e.timeStamp, true);
    };
    const onTouchMove = (e: TouchEvent) => {
      const d = drag.current;
      if (!d || !d.fromScrollBody || d.lockedScroll || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - d.startX;
      const dy = t.clientY - d.startY;
      if (!d.active) {
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
          d.lockedScroll = true;
          return;
        }
        if (dy < -4) {
          // User is scrolling down through chat content; hand control to native scrolling.
          d.lockedScroll = true;
          return;
        }
        if (dy < 8) return;
        if (!isScrollAtTop(e.target, el)) {
          d.lockedScroll = true;
          return;
        }
        d.active = true;
      }
      if (e.cancelable) e.preventDefault();
      applyVerticalDrag(el, d, t.clientY);
      d.last = [...d.last.slice(-4), { t: e.timeStamp, x: t.clientX, y: t.clientY }];
    };
    const onTouchEnd = () => {
      const d = drag.current;
      if (!d || !d.fromScrollBody) return;
      drag.current = null;
      commitDrag(el, d);
    };
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  });

  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = e.key === "ArrowUp" || e.key === "End" ? "full" : e.key === "ArrowDown" ? (snap === "full" ? "half" : "bar") : e.key === "Home" ? "bar" : null;
    if (!next) return;
    e.preventDefault();
    if (next === "bar") collapse();
    else setSnap(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || !expanded || e.defaultPrevented) return;
    e.preventDefault();
    collapse();
  };
  // iOS scrolls the page to show a focused field over its keyboard; the bar already sits on the keyboard (mobile.css).
  const onFocusChange = (e: { target: EventTarget }) => {
    if (!IOS || !(e.target instanceof HTMLTextAreaElement)) return;
    scrollTo(0, 0);
    setTimeout(() => scrollTo(0, 0), 300);
  };

  const row = (children: ReactNode) => (
    <div className="phone-chat-row" hidden={suppressed}>
      {lead}
      {children}
    </div>
  );
  const body = def ? (
    <PhoneChatContext.Provider value={ctx}>
      <ChatBoundary
        fallback={row(
          <>
            <span className="phone-chat-note">{phrase("The assistant couldn't load")}</span>
            <Button icon={RotateCw} onClick={() => location.reload()}>{phrase("Reload")}</Button>
          </>,
        )}
      >
        {def.render()}
      </ChatBoundary>
    </PhoneChatContext.Provider>
  ) : pending ? (
    row(<span className="phone-chat-wait" aria-hidden="true" />)
  ) : (
    row(
      ask && (
        <Button
          className="phone-chat-ask"
          icon={Sparkles}
          onClick={() => {
            askedAt = performance.now();
            onAsk(ask.id);
          }}
        >
          {phrase("Ask the assistant in")} {ask.name}
        </Button>
      ),
    )
  );

  return (
    <>
      <section ref={box} className="phone-chat" aria-label={phrase("Assistant")} data-compact={tablet ? "tablet" : "phone"} data-state={expanded ? "expanded" : "bar"} data-snap={snap} data-suppressed={suppressed ? "" : undefined}>
        <div
          ref={layer}
          className="phone-chat-layer"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onFocus={onFocusChange}
          onBlur={onFocusChange}
          onPointerDown={onLayerPointerDown}
          onPointerMove={onLayerPointerMove}
          onPointerUp={onLayerPointerUp}
          onPointerCancel={onLayerPointerUp}
        >
          <button
            type="button"
            className="phone-chat-handle"
            aria-label={phrase(simple ? "Resize chat" : "Resize Assistant")}
            aria-description={phrase(snap === "full" ? "Full height. Drag down to close, or tap to change the height." : "Half height. Drag down to close, or tap to change the height.")}
            hidden={!expanded}
            onPointerDown={onHandlePointerDown}
            onPointerMove={onHandlePointerMove}
            onPointerUp={onHandlePointerUp}
            onPointerCancel={onHandlePointerUp}
            onClick={() => (dragged.current ? (dragged.current = false) : setSnap(snap === "full" ? "half" : "full"))}
            onKeyDown={onHandleKey}
          >
            <span className="ui-sheet-grip" aria-hidden="true" />
          </button>
          {body}
        </div>
      </section>
      {tools && <ToolsSheet kind={kind} readOnly={readOnlyReason} onClose={closeTools} />}
    </>
  );
}
