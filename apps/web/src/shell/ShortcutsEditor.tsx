/**
 * Keyboard shortcuts you can change (Preferences, Keyboard): every command
 * registered now, grouped as on the shortcut sheet, with its keys and
 * Change, Remove and Reset. Changes go into the user's keymap
 * (ui/commands/keymap.ts) at once. A key that another tool already uses is
 * never taken silently: the row asks first (ui/commands/conflicts.ts). Push
 * to talk takes part as the pseudo-command "voice.pushToTalk".
 */
import { phrase } from "../i18n";
import { Keyboard, RotateCcw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PTT_DEFAULT, PTT_ID, PTT_LABEL, pttBinding, talkSurfaceOpen, usePushToTalk } from "../ai/voice/pushToTalk";
import { Button, Checkbox, confirmDialog, Dialog, formatShortcut, IconButton, Input, Kbd, registry, useKeymap, type IconComponent } from "../ui";
import {
  bindingsOf,
  clashesFor,
  findCollisions,
  overrideOf,
  reservedReason,
  setKeymap,
  shortcutFromEvent,
  withoutChord,
  type BindingOwner,
  type BindingScope,
  type Clash,
  type Collision,
  type Keymap,
} from "../ui/commands";
import { detectPlatform } from "../ui/commands/keys";
import { COMMAND_GROUPS, needsArguments } from "./commandMeta";
import "./ShortcutsEditor.css";

interface Row {
  owner: BindingOwner;
  icon?: IconComponent;
  /** The built-in keys, for Reset and for telling a change from going back to them. */
  defaults: readonly string[];
  overridden: boolean;
}

interface Pending {
  id: string;
  shortcut: string;
  clashes: Clash[];
}

type Note = { id: string; text: string; tone: "error" | "info" };

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const MODE_WORDS: Partial<Record<BindingScope, string>> = { sketch: "While sketching", dialog: "While a feature's dialog is open" };

/** One sentence about a mode's key shadowing another's: which one runs when. */
function shadowText(a: BindingOwner, b: BindingOwner, chord: string): string {
  const [mode, other] = MODE_WORDS[a.scope] ? [a, b] : [b, a];
  return `${MODE_WORDS[mode.scope] ?? "In its mode"}, ${chord} runs ${mode.label}; otherwise ${other.label}.`;
}

const labels = (cs: readonly { owner: BindingOwner }[]) => cs.map((c) => c.owner.label).join(", ");

export default function ShortcutsEditor({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const platform = useMemo(detectPlatform, []);
  const version = useSyncExternalStore(registry.subscribe, registry.getVersion);
  const km = useKeymap();
  const ptt = usePushToTalk();
  const [query, setQuery] = useState("");
  const [onlyConflicts, setOnlyConflicts] = useState(false);
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [announce, setAnnounce] = useState("");
  const talkHere = talkSurfaceOpen();
  const fmt = (s: string) => formatShortcut(s, platform);

  const rows = useMemo(() => {
    const out: Row[] = registry
      .entries()
      .filter((e) => !needsArguments(e.command) || bindingsOf(e.command).length > 0)
      .map(({ command: c, scope }) => ({
        owner: { id: c.id, label: c.label, scope, bindings: bindingsOf(c) },
        icon: c.icon,
        defaults: bindingsOf(c.defaults ?? c),
        overridden: overrideOf(c.id, km) !== undefined,
      }));
    const key = pttBinding(km);
    out.push({ owner: { id: PTT_ID, label: PTT_LABEL, scope: "talk", bindings: key ? [key] : [] }, defaults: [PTT_DEFAULT], overridden: overrideOf(PTT_ID, km) !== undefined });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, km]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.owner.id, r])), [rows]);
  const groupOf = useMemo(() => new Map(registry.entries().map((e) => [e.command.id, e.command.group])), [version]);

  // Push to talk turned off reserves nothing.
  const owners = useMemo(() => rows.map((r) => r.owner).filter((o) => o.id !== PTT_ID || ptt.enabled), [rows, ptt.enabled]);
  const collisions = useMemo(() => findCollisions(owners, { platform, talkHere }), [owners, platform, talkHere]);
  const collisionsOf = useMemo(() => {
    const m = new Map<string, Collision[]>();
    for (const c of collisions) for (const id of [c.a.id, c.b.id]) m.set(id, [...(m.get(id) ?? []), c]);
    return m;
  }, [collisions]);
  const conflictCount = collisions.filter((c) => c.kind === "conflict").length;
  const hasConflict = (id: string) => (collisionsOf.get(id) ?? []).some((c) => c.kind === "conflict");
  const anyOverridden = rows.some((r) => r.overridden);

  /** Writes `changes` (id to keys) in one go; keys equal to the defaults drop the override. */
  const apply = (changes: [string, readonly string[]][]) => {
    const next: Record<string, readonly string[]> = { ...km };
    for (const [id, keys] of changes) {
      const r = byId.get(id);
      if (r && sameList(keys, r.defaults)) delete next[id];
      else next[id] = keys;
    }
    setKeymap(next as Keymap);
  };

  const propose = (id: string, shortcut: string) => {
    const row = byId.get(id);
    if (!row) return;
    const reason = reservedReason(shortcut, platform);
    if (reason) {
      setNote({ id, text: reason, tone: "error" });
      setAnnounce(reason);
      return;
    }
    const clashes = clashesFor(id, row.owner.scope, shortcut, owners, { platform, talkHere });
    const hard = clashes.filter((c) => c.kind === "conflict");
    if (hard.length) {
      setPending({ id, shortcut, clashes: hard });
      setAnnounce(`${fmt(shortcut)} is already used by ${labels(hard)}.`);
      return;
    }
    apply([[id, [shortcut]]]);
    const shadow = clashes[0];
    const text = shadow ? shadowText(row.owner, shadow.owner, fmt(shortcut)) : null;
    setNote(text ? { id, text, tone: "info" } : null);
    setAnnounce(`${row.owner.label}: ${fmt(shortcut)}.${text ? ` ${text}` : ""}`);
  };

  const takeOver = () => {
    if (!pending) return;
    const row = byId.get(pending.id);
    apply([...pending.clashes.map((c): [string, readonly string[]] => [c.owner.id, withoutChord(c.owner.bindings, pending.shortcut, platform)]), [pending.id, [pending.shortcut]]]);
    setAnnounce(`${row?.owner.label ?? ""}: ${fmt(pending.shortcut)}. Removed from ${labels(pending.clashes)}.`);
    setPending(null);
    setNote(null);
  };

  // Recording: the next chord, before anything else on the page sees it (the dispatcher, push to talk, the dialog's Esc).
  const swallowKeyUp = useRef(false);
  useEffect(() => {
    if (!recording) return;
    const id = recording;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setRecording(null);
        setAnnounce("Not changed.");
        return;
      }
      // A modifier on its own: keep listening for the rest of the chord.
      const s = shortcutFromEvent(e, platform);
      if (!s) return;
      swallowKeyUp.current = true;
      setRecording(null);
      propose(id, s);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
    // propose reads this render's rows; a new render re-arms with fresh ones.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, rows, owners]);
  // The key-up of the recorded chord would click the focused Change button (Space, Enter).
  useEffect(() => {
    const onKeyUp = (e: KeyboardEvent) => {
      if (!swallowKeyUp.current) return;
      swallowKeyUp.current = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keyup", onKeyUp, true);
    return () => window.removeEventListener("keyup", onKeyUp, true);
  }, []);

  const startRecording = (id: string) => {
    setPending(null);
    setNote(null);
    setRecording(id);
    setAnnounce("Press the new keys. Esc cancels.");
  };

  const resetAll = async () => {
    const ok = await confirmDialog({ title: "Reset all shortcuts?", description: "Every tool goes back to the keys it came with, push to talk included.", confirmLabel: "Reset all", destructive: true });
    if (!ok) return;
    setKeymap({});
    setPending(null);
    setNote(null);
    setAnnounce("All shortcuts are back to their defaults.");
  };

  const q = query.trim().toLowerCase();
  const visible = (r: Row) =>
    (!onlyConflicts || hasConflict(r.owner.id)) &&
    (!q || r.owner.label.toLowerCase().includes(q) || r.owner.id.toLowerCase().includes(q) || r.owner.bindings.some((b) => fmt(b).toLowerCase().includes(q)));
  const pttRow = byId.get(PTT_ID);
  const sections: [string, Row[]][] = [
    ["Voice", pttRow && visible(pttRow) ? [pttRow] : []],
    ...COMMAND_GROUPS.map(([g, title]): [string, Row[]] => [title, rows.filter((r) => r.owner.id !== PTT_ID && groupOf.get(r.owner.id) === g && visible(r)).sort((a, b) => a.owner.label.localeCompare(b.owner.label))]),
  ];
  const shown = sections.filter(([, rs]) => rs.length);

  const rowView = (r: Row) => {
    const { owner } = r;
    const isRec = recording === owner.id;
    const mine = collisionsOf.get(owner.id) ?? [];
    const other = (c: Collision) => (c.a.id === owner.id ? c.b : c.a);
    const conflicts = mine.filter((c) => c.kind === "conflict");
    const shadows = mine.filter((c) => c.kind === "shadow");
    const Icon = r.icon ?? (owner.id === PTT_ID ? Keyboard : null);
    const p = pending?.id === owner.id ? pending : null;
    const n = note?.id === owner.id ? note : null;
    return (
      <li key={owner.id} className={`sh-keys-row${conflicts.length ? " has-conflict" : ""}${isRec ? " is-recording" : ""}`}>
        <div className="sh-keys-main">
          <span className="sh-keys-icon" aria-hidden="true">{Icon && <Icon size={16} />}</span>
          <span className="sh-keys-label">
            <span className="sh-keys-name">{owner.label}</span>
            {owner.id === PTT_ID && !ptt.enabled && <span className="sh-keys-note">{phrase("Off: turn on push to talk in Preferences.")}</span>}
            {conflicts.map((c) => (
              <span key={other(c).id} className="sh-keys-note is-conflict">
                {phrase("Same key as")} {other(c).label} ({fmt(c.binding)})
              </span>
            ))}
            {shadows.map((c) => (
              <span key={other(c).id} className="sh-keys-note">{shadowText(owner, other(c), fmt(c.binding))}</span>
            ))}
          </span>
          <span className="sh-keys-keys">
            {isRec ? (
              <span className="sh-keys-recording">{phrase("Press keys… Esc to cancel")}</span>
            ) : owner.bindings.length ? (
              owner.bindings.map((b, i) => <Kbd key={b} shortcut={b} platform={platform} className={i > 0 ? "sh-keys-extra" : undefined} />)
            ) : (
              <span className="sh-keys-none">{phrase("No shortcut")}</span>
            )}
          </span>
          <span className="sh-keys-actions">
            <Button size="sm" variant={isRec ? "secondary" : "ghost"} aria-label={isRec ? `Cancel changing ${owner.label}` : `Change the shortcut for ${owner.label}`} onClick={() => (isRec ? setRecording(null) : startRecording(owner.id))}>
              {isRec ? "Cancel" : "Change"}
            </Button>
            <IconButton
              size={24}
              icon={X}
              label={`Remove the shortcut for ${owner.label}`}
              disabled={!owner.bindings.length}
              disabledReason="It has no shortcut."
              onClick={() => {
                apply([[owner.id, []]]);
                setAnnounce(`${owner.label} has no shortcut now.`);
              }}
            />
            <IconButton
              size={24}
              icon={RotateCcw}
              label={r.defaults.length ? `Reset to ${r.defaults.map(fmt).join(" or ")}` : "Reset to no shortcut"}
              disabled={!r.overridden}
              disabledReason="It has its default keys."
              onClick={() => {
                const next: Record<string, readonly string[]> = { ...km };
                delete next[owner.id];
                setKeymap(next);
                setAnnounce(`${owner.label} is back to its default.`);
              }}
            />
          </span>
        </div>
        {p && (
          <div className="sh-keys-confirm" role="group" aria-label={phrase("Shortcut already used")}>
            <p>
              <Kbd shortcut={p.shortcut} platform={platform} /> {phrase("is already used by")} {labels(p.clashes)}.
            </p>
            <div className="sh-keys-confirm-actions">
              <Button size="sm" variant="primary" onClick={takeOver}>
                Use it here (removes it from {labels(p.clashes)})
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setPending(null);
                  setAnnounce("Not changed.");
                }}
              >
                {phrase("Cancel")}
              </Button>
            </div>
          </div>
        )}
        {n && <p className={`sh-keys-message${n.tone === "error" ? " is-error" : ""}`}>{n.text}</p>}
      </li>
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // Esc while recording only stops the recording (the listener above takes it first).
        if (!o) setRecording(null);
        onOpenChange(o);
      }}
      title={phrase("Keyboard shortcuts")}
      description="Change the key for any tool; it works at once in this browser. Tools of other modes (Sketch, Drawing, Manufacture) are listed while that mode is open."
      size={800}
      className="sh-keys"
      footer={
        <>
          <Button variant="ghost" icon={RotateCcw} disabled={!anyOverridden} disabledReason="Every shortcut has its default keys." onClick={() => void resetAll()} className="sh-keys-reset">
            {phrase("Reset all shortcuts")}
          </Button>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            {phrase("Done")}
          </Button>
        </>
      }
    >
      <div className="sh-keys-bar">
        <Input type="search" aria-label={phrase("Search shortcuts")} placeholder={phrase("Search tools or keys")} value={query} onChange={(e) => setQuery(e.target.value)} className="sh-keys-search" />
        {(conflictCount > 0 || onlyConflicts) && (
          <Checkbox checked={onlyConflicts} onCheckedChange={setOnlyConflicts} label={`Only conflicts (${conflictCount})`} />
        )}
      </div>
      <p className="ui-sr-only" aria-live="polite">
        {announce}
      </p>
      {shown.length ? (
        <div className="sh-keys-list">
          {shown.map(([title, rs]) => (
            <section key={title} className="sh-keys-group" aria-label={title}>
              <h3 className="sh-shortcuts-title">{title}</h3>
              <ul className="sh-keys-rows">{rs.map(rowView)}</ul>
            </section>
          ))}
        </div>
      ) : (
        <p className="sh-keys-empty">{onlyConflicts ? "No conflicts." : `No tool matches "${query}".`}</p>
      )}
    </Dialog>
  );
}
