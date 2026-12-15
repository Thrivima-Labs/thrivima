import { hasPhrase, onLanguageChange, phrase } from "../../i18n";
import { matchesShortcut, type KeyLike, type Platform } from "./keys";
import { bindingsOf, getKeymap, subscribeKeymap, withKeymap, type Keymap } from "./keymap";
import type { Command, Scope } from "./types";

/** Innermost first (plan D-19). */
export const SCOPE_RANK: Readonly<Record<Scope, number>> = { app: 0, document: 1, tab: 2, dialog: 3, sketch: 4 };
const RANK = SCOPE_RANK;

/** A command and the scope that registered it. */
export interface ScopedCommand {
  command: Command;
  scope: Scope;
}

interface Registration {
  scope: Scope;
  seq: number;
  /** Read at dispatch time so a command always runs its owner's latest closure. */
  get: () => readonly Command[];
}

export const isEnabled = (c: Command) => (c.enabled ? c.enabled() : true);

export class CommandRegistry {
  private regs: Registration[] = [];
  private seq = 0;
  private version = 0;
  private listeners = new Set<() => void>();

  /** `keymap`: the user's key overrides (keymap.ts); tests pass their own. */
  constructor(private readonly keymap: () => Keymap = getKeymap) {}

  /** A registration's commands as the user sees them: with their own keys. */
  private commandsOf(r: Registration, km: Keymap = this.keymap()): Command[] {
    return r.get().map((c) => localized(withKeymap(c, km)));
  }

  register(scope: Scope, get: () => readonly Command[]): () => void {
    const reg: Registration = { scope, seq: ++this.seq, get };
    this.regs.push(reg);
    this.notify();
    return () => {
      const i = this.regs.indexOf(reg);
      if (i < 0) return;
      this.regs.splice(i, 1);
      this.notify();
    };
  }

  /** Tells subscribers (palette, menus, header buttons) that labels or enabled states may have changed. */
  notify() {
    this.version++;
    for (const l of [...this.listeners]) l();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = () => this.version;

  /** Within one scope the most recent registration wins, like a stack of mounted components. */
  private innermostFirst(): Registration[] {
    return [...this.regs].sort((a, b) => RANK[b.scope] - RANK[a.scope] || b.seq - a.seq);
  }

  /** What `id` means right now: the innermost definition, even when it is disabled. */
  resolve(id: string): Command | undefined {
    for (const r of this.innermostFirst()) {
      const c = r.get().find((x) => x.id === id);
      if (c) return localized(withKeymap(c, this.keymap()));
    }
    return undefined;
  }

  /**
   * Runs the innermost definition of `id`. A disabled inner definition does not
   * fall through to an outer one: Undo with an empty sketch history must not
   * undo the document step that created the sketch (SK-5).
   */
  run(id: string, args?: unknown): boolean {
    const c = this.resolve(id);
    if (!c || !isEnabled(c)) return false;
    c.run(args);
    return true;
  }

  /** One command per id, innermost definition first. */
  list(filter?: (c: Command) => boolean): Command[] {
    return this.entries().flatMap((e) => (!filter || filter(e.command) ? [e.command] : []));
  }

  /**
   * One command per id with the scope that defines it, innermost first. With
   * `within`, only that scope and the scopes outside it count: a Component
   * menu (tab) never offers the sketch's commands, while a sketch menu still
   * sees the document's.
   */
  entries(within?: Scope): ScopedCommand[] {
    const seen = new Set<string>();
    const out: ScopedCommand[] = [];
    const limit = within ? RANK[within] : Infinity;
    const km = this.keymap();
    for (const r of this.innermostFirst()) {
      if (RANK[r.scope] > limit) continue;
      for (const c of this.commandsOf(r, km)) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push({ command: c, scope: r.scope });
      }
    }
    return out;
  }

  /**
   * Every registration's commands, outer definitions included (the document's
   * Undo under the sketch's): what the icon-coverage page and audits walk.
   */
  all(): ScopedCommand[] {
    const km = this.keymap();
    return this.innermostFirst().flatMap((r) => this.commandsOf(r, km).map((command) => ({ command, scope: r.scope })));
  }

  /**
   * The command a key event triggers: the innermost one bound to the key.
   * In a text field only commands that allow it are considered, so the field
   * keeps its own keys and outer commands that allow input still work.
   */
  match(e: KeyLike, platform: Platform, inEditable: boolean): Command | undefined {
    const km = this.keymap();
    for (const r of this.innermostFirst())
      for (const c of this.commandsOf(r, km)) {
        if (inEditable && !c.allowInInput) continue;
        if (bindingsOf(c).some((s) => safeMatch(s, e, platform))) return c;
      }
    return undefined;
  }
}

/**
 * A command as the user reads it: its label and description in the interface
 * language (i18n/phrases), when there is a translation. The English label
 * joins the keywords, so the palette and the assistant's list_commands still
 * find "Extrude" in a Japanese interface; ids, arguments and runs are untouched.
 */
export function localized<C extends Command>(c: C): C {
  const label = hasPhrase(c.label);
  const description = !!c.description && hasPhrase(c.description);
  if (!label && !description) return c;
  return {
    ...c,
    label: phrase(c.label),
    description: phrase(c.description),
    keywords: label ? [...(c.keywords ?? []), c.label] : c.keywords,
  };
}

const warned = new Set<string>();
// One stream's typo in a shortcut must not break every other key binding.
function safeMatch(shortcut: string, e: KeyLike, platform: Platform): boolean {
  try {
    return matchesShortcut(shortcut, e, platform);
  } catch (err) {
    if (!warned.has(shortcut)) {
      warned.add(shortcut);
      console.warn(err);
    }
    return false;
  }
}

/** The app-wide registry the keyboard dispatcher and `runCommand` use. */
export const registry = new CommandRegistry();
// Menus, the palette and tooltips re-read their keys when the user changes one.
subscribeKeymap(() => registry.notify());
// ...and their labels when the interface language changes.
onLanguageChange(() => registry.notify());

export function runCommand(id: string, args?: unknown): boolean {
  return registry.run(id, args);
}
