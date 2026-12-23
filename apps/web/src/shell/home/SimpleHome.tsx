/**
 * A phone's home in the simple view (docs/design/mobile-chat.md §7): one question, the person's designs or four things
 * to try, and one box at the foot that never moves. The box is the same one a design has (phone/messageBox.css), so
 * making a design and changing it is one thing to learn. An example opens as a finished design (examples/), free and at
 * once; only words cost coins. Everything else the home page does (projects, sharing, imports) is in the expert view,
 * behind the header's menu.
 */
import { Copy, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ACTION_WORDS } from "../../ai/limitWords";
import { platformState, refreshPlatform, refusalNow, subscribePlatform, triesText } from "../../ai/platform";
import { paysCoins } from "../../ai/whoPays";
import { phrase, t } from "../../i18n";
import { ActionSheet, SheetRow } from "../../ui/components/ActionSheet";
import { useKeyboardInset } from "../../ui/lib/keyboardInset";
import { partsHeldUp, watchLine } from "../../ui/lib/parts";
import { Skeleton, Spinner, Textarea } from "../../ui";
import { endGuest, useGuestSession } from "../guest";
import { CoinCost, useCoinCheck, useCoins } from "../phone/CoinCost";
import { openCoins } from "../phone/coinsBus";
import { stopMaking } from "../phone/making";
import { RenameDialog } from "../phone/RenameDialog";
import { DesignTile } from "./DesignTile";
import { HOME_DRAFT, pictureOf, SIMPLE_EXAMPLES, type SimpleExampleId } from "./make";
import { examplesNote, FULL_TITLE, fullText } from "../../cloud/designRoom";
import type { DesignRoom } from "../../cloud/types";
import { openDeleted } from "./deletedBus";
import type { HomeDoc } from "./types";
import { wayOn } from "./wayOn";
import "./simple.css";

/** How many designs show before "See all": three rows. */
const FIRST = 6;

export interface SimpleHomeProps {
  header: ReactNode;
  /** A design is being created: the box is read-only and the button spins. */
  busy: boolean;
  /** False: the internet went before anything was made of the words. */
  onMake(prompt: string): Promise<boolean>;
  /** How the free account stands with the number of designs; null while nothing limits it. */
  room: DesignRoom | null;
  /** Leads to the plans, while one can be bought. */
  onPlans?(): void;
  /** Opens a ready-made design as the person's own. */
  onExample(id: SimpleExampleId): void;
  /** The person's designs, newest first; null while the list loads. */
  designs: HomeDoc[] | null;
  onRename(d: HomeDoc, name: string): void;
  onCopy(d: HomeDoc): void;
  onDelete(d: HomeDoc): void;
  /** Some were deleted and can be put back (DeletedSheet.tsx). */
  hasDeleted: boolean;
  /** The list could not be read. */
  failed: boolean;
  onRetry(): void;
}

export function SimpleHome({ header, busy, onMake, room, onPlans, onExample, designs, onRename, onCopy, onDelete, hasDeleted, failed, onRetry }: SimpleHomeProps) {
  const [text, setText] = useDraft(busy);
  const main = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const dock = useDockHeight();
  const [focused, setFocused] = useState(false);
  // The box said "First type what you want." and nothing has been typed since.
  const [asked, setAsked] = useState(false);
  const typing = useKeyboardUp(focused);
  // Where the phone's keyboard lies over the page (iOS), the page ends on it (styles/mobile.css).
  useKeyboardInset(0);

  const guest = useGuestSession();
  const coins = useCoins();
  // Asked again on every visit: a design has been paid for since, or a guest has come back with an account of their own.
  useEffect(() => {
    if (platformState().allowance) void refreshPlatform();
  }, [guest]);
  const [pays] = useState(() => paysCoins());
  const check = useCoinCheck(pays ? text : "", { empty: true });
  const allowance = useSyncExternalStore(subscribePlatform, platformState, platformState).allowance;
  // An older server counts a guest's messages, not coins.
  const tries = guest && !coins ? (allowance?.messages ?? null) : null;
  const { action, why } = wayOn(text, { allowance: pays ? allowance : null, check, tries: tries && tries.left });
  const refused = why !== null;
  useEffect(() => {
    // A pause has no end known in advance: asked again as someone starts to type, or the box would refuse what works by now.
    if (refused && !refusalNow()?.resetsAt) void refreshPlatform();
  }, [refused]);
  const [asking, setAsking] = useState(false);
  const costId = useId();
  // No more designs on this account: said before anything is typed or tapped, and nothing is offered that would be refused.
  const full = room?.full ?? false;

  // Sent without internet: the words stay here, where they are safe, and go when it is back. Other words, or a second
  // tap, are second thoughts.
  const [waiting, setWaiting] = useState(false);
  const make = async () => {
    const words = text.trim();
    // It also starts by itself, after a wait: by then the words may be gone, or refused.
    if (!words || (pays && refusalNow())) return;
    if (!navigator.onLine || !(await onMake(words))) setWaiting(true);
  };
  // The internet went after the tap, before the card of a design on its way had come (phone/MakingHost.tsx): the same
  // words as above then, and the same second tap.
  const held = useSyncExternalStore(watchLine, partsHeldUp, () => false) && busy;
  const latestMake = useRef(make);
  latestMake.current = make;
  useEffect(() => {
    if (!waiting) return;
    const go = () => {
      setWaiting(false);
      void latestMake.current();
    };
    // It can be back before this listens.
    if (navigator.onLine) return go();
    addEventListener("online", go, { once: true });
    return () => removeEventListener("online", go);
  }, [waiting]);

  /** Make it, and the keyboard's Go: the same thing. Short of coins, or refused, it never sends, and the words stay. */
  const submit = () => {
    if (held) return stopMaking();
    if (busy || asking || full) return;
    if (waiting) return setWaiting(false);
    if (!text.trim()) {
      setAsked(true);
      box.current?.focus();
    } else if (action === "make") void make();
    else if (action === "coins") openCoins();
    else if (action === "signup") endGuest("register");
    else if (action === "retry") {
      setAsking(true);
      void refreshPlatform().finally(() => (setAsking(false), void latestMake.current()));
    }
  };
  const type = (next: string) => {
    setText(next);
    setAsked(false);
    setWaiting(false);
  };

  const mine = designs && designs.length > 0;
  const examples = !full || !!room?.examples;
  const note = room && examplesNote(room);
  return (
    <div className="dashboard sh-dashboard sh-simple" data-typing={typing ? "" : undefined}>
      {header}
      <main ref={main} className="sh-simple-main" tabIndex={-1} data-sh-main="" aria-labelledby="sh-home-title">
        <h1 id="sh-home-title" className="sh-simple-title">{phrase(full ? FULL_TITLE : "What do you want to make?")}</h1>
        {full && room && (
          <div className="sh-simple-lead sh-simple-full">
            <p>{fullText(room)}</p>
            <p>{phrase("Deleting one does not make room.")}</p>
            {onPlans && <button type="button" className="sh-simple-more" onClick={onPlans}>{phrase("See plans")}</button>}
          </div>
        )}
        {designs && !mine && !full && (
          <p className="sh-simple-lead">
            {/* A line each where both do not fit on one. "Write", not "say": there is no microphone here, and people looked for it. */}
            <span>{phrase("Write it in your own words.")}</span> <span>{phrase("Then save it or 3D print it.")}</span>
          </p>
        )}
        <div className="sh-simple-list">
          {failed ? (
            <div className="sh-simple-failed" role="alert">
              <p>{phrase("Your designs didn't load.")}</p>
              <button type="button" className="sh-simple-more" onClick={onRetry}>{phrase("Try again")}</button>
            </div>
          ) : !designs ? (
            <Loading />
          ) : (
            mine && <Designs designs={designs} main={main} onRename={onRename} onCopy={full ? null : onCopy} onDelete={onDelete} />
          )}
          {designs && examples && (
            <section aria-labelledby="sh-simple-try">
              <h2 id="sh-simple-try" className="sh-simple-sub">{phrase("Try one of these")}</h2>
              {note && <p className="sh-simple-note">{note}</p>}
              <div className={mine ? "sh-simple-chips" : "sh-simple-cards"}>
                {SIMPLE_EXAMPLES.map((x) => (
                  <button key={x.id} type="button" className={mine ? "sh-simple-chip" : "sh-simple-card"} onClick={() => !busy && onExample(x.id)}>
                    {!mine && <img src={pictureOf(x.id)} alt="" width={346} height={184} loading="eager" decoding="async" draggable={false} />}
                    <span>{phrase(x.label)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {designs && hasDeleted && <button type="button" className="sh-simple-deleted" onClick={openDeleted}>{phrase("Deleted designs")}</button>}
        </div>
      </main>
      {/* Words typed before the account was full stay where they can be read and copied. */}
      {(!full || !!text.trim()) && <form
        ref={dock}
        className="sh-simple-dock"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="tv-box">
          <Textarea
            ref={box}
            className="tv-box-text"
            rows={2}
            autoGrow
            maxRows={5}
            value={text}
            readOnly={busy || full}
            aria-labelledby="sh-home-title"
            placeholder={phrase("Example: a box for my earphones")}
            enterKeyHint="go"
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
          />
          {!full && <div className="tv-box-foot">
            {!waiting && !held && !why && <CoinCost check={check} costId={costId} />}
            {!waiting && !held && !why && tries !== null && !!text.trim() && <p id={costId} className="tv-cost">{phrase(triesText(tries))}</p>}
            {/* There from the start, or a screen reader misses its words. */}
            <p id={why && !waiting ? costId : undefined} className={asked || waiting || why || held ? "tv-cost sh-simple-ask" : "ui-sr-only"} role="status">
              {why && !waiting && !held ? phrase(why) : waiting || held ? phrase("No internet. It starts by itself when it's back.") : asked && phrase("First type what you want.")}
            </p>
            {action && (
              <button type="submit" className="tv-send has-word" aria-busy={busy || waiting || asking || undefined} aria-describedby={!waiting && !held && (why || check || tries !== null) ? costId : undefined}>
                {(busy || waiting || asking) && <Spinner size={20} label="" />}
                {phrase(action === "make" || waiting ? "Make it" : ACTION_WORDS[action])}
              </button>
            )}
          </div>}
        </div>
      </form>}
    </div>
  );
}

/** Four quiet cards where the designs or the examples will be: nothing jumps when they come. */
function Loading() {
  return (
    <div className="sh-simple-cards is-loading" aria-hidden="true">
      {[0, 1, 2, 3].map((n) => <Skeleton key={n} height="100%" />)}
    </div>
  );
}

/** How much of the list was open, and how far down it was: the page is built anew on the way back from a design. */
let left: { all: boolean; top: number; count: number } | null = null;

function Designs({ designs, main, onRename, onCopy, onDelete }: { designs: HomeDoc[]; main: { current: HTMLElement | null }; onCopy: SimpleHomeProps["onCopy"] | null } & Pick<SimpleHomeProps, "onRename" | "onDelete">) {
  const [all, setAll] = useState(left?.all ?? false);
  const now = useRef({ all, count: designs.length });
  now.current = { all, count: designs.length };
  useLayoutEffect(() => {
    const el = main.current;
    if (!el) return;
    // A design made since is the first in the list: up there is where to look for it.
    if (left && designs.length <= left.count) el.scrollTop = left.top;
    return () => {
      left = { ...now.current, top: el.scrollTop };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const list = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<HomeDoc | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState<HomeDoc | null>(null);
  // What a row chose, done once the sheet is gone (ActionSheet): a dialog under a closing sheet would lose focus to it.
  const chosen = useRef<(() => void) | null>(null);
  const choose = (then: () => void) => {
    chosen.current = then;
    setMenuOpen(false);
  };
  const open = (d: HomeDoc) => {
    setMenu(d);
    setMenuOpen(true);
    setCopied(false);
  };

  // One fewer: the tile that had focus may be the one that went, and focus goes to the page, not to nowhere. One more
  // is the copy just made, first in the list: up there is where to look for it.
  const count = useRef(designs.length);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (designs.length < count.current && document.activeElement === document.body) main.current?.focus({ preventScroll: true });
    if (designs.length > count.current) main.current?.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    count.current = designs.length;
  }, [designs.length, main]);

  const shown = all ? designs : designs.slice(0, FIRST);
  return (
    <section aria-labelledby="sh-simple-mine">
      <h2 id="sh-simple-mine" className="sh-simple-sub">{phrase("Your designs")}</h2>
      <ul ref={list} className="sh-tiles">
        {shown.map((d) => (
          <DesignTile key={d.id} doc={d} onMenu={() => open(d)} />
        ))}
      </ul>
      {designs.length > shown.length && (
        <button
          type="button"
          className="sh-simple-more"
          onClick={() => {
            setAll(true);
            // The button goes: focus moves on to the first design it brought.
            requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>(".sh-tile-name")[FIRST]?.focus({ preventScroll: true }));
          }}
        >
          {t("home.seeAll", { n: designs.length })}
        </button>
      )}
      <ActionSheet
        open={menuOpen}
        onOpenChange={setMenuOpen}
        title={menu?.name ?? ""}
        onClosed={() => {
          chosen.current?.();
          chosen.current = null;
        }}
      >
        {menu && !menu.can.rename && <SheetRow icon={Pencil} label="Change name" onSelect={() => choose(() => setRenaming(menu))} />}
        {menu && !menu.can.duplicate && onCopy && <SheetRow icon={Copy} label="Make a copy" onSelect={() => choose(() => (setCopied(true), onCopy(menu)))} />}
        {menu && !menu.can.trash && <SheetRow icon={Trash2} label="Delete" tone="danger" onSelect={() => choose(() => onDelete(menu))} />}
      </ActionSheet>
      <span className="ui-sr-only" role="status">{copied && phrase("Copy made")}</span>
      <RenameDialog open={!!renaming} name={renaming?.name ?? ""} onClose={() => setRenaming(null)} onRename={(name) => renaming && onRename(renaming, name)} />
    </section>
  );
}

// ---------------------------------------------------------------- the box

/**
 * The box's words, kept for this tab: "Get coins" can lead to the sign-up page, and a child who comes back finds what
 * they typed. They go once a design has been made of them.
 */
function useDraft(busy: boolean): [string, (s: string) => void] {
  const [text, setText] = useState(() => {
    try {
      return sessionStorage.getItem(HOME_DRAFT) ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    try {
      // While it is being made the words are the design's; a failed try puts them back here.
      if (text && !busy) sessionStorage.setItem(HOME_DRAFT, text);
      else sessionStorage.removeItem(HOME_DRAFT);
    } catch {
      /* storage off: the words last as long as the page */
    }
  }, [text, busy]);
  return [text, setText];
}

/** The box's height, for what stands above it: a notice ("Deleted · Undo") must not cover it. */
function useDockHeight() {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty("--ui-chat-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--ui-chat-h");
    };
  }, []);
  return ref;
}

/**
 * Whether the phone's own keyboard is up for the box. No browser says so: it shows as a page (Android) or a visible
 * part of one (iOS) much shorter than it was at this width. Focus alone is not enough, since Android's Back puts the
 * keyboard away and leaves the focus.
 */
function useKeyboardUp(focused: boolean): boolean {
  const [up, setUp] = useState(false);
  const tallest = useRef(new Map<number, number>());
  useEffect(() => {
    const vv = window.visualViewport;
    const look = () => {
      const { innerWidth: w, innerHeight: h } = window;
      const full = Math.max(tallest.current.get(w) ?? 0, h);
      tallest.current.set(w, full);
      setUp(focused && Math.min(h, vv && vv.scale < 1.05 ? vv.height : h) < full * 0.78);
    };
    look();
    addEventListener("resize", look);
    vv?.addEventListener("resize", look);
    return () => {
      removeEventListener("resize", look);
      vv?.removeEventListener("resize", look);
    };
  }, [focused]);
  return up;
}
