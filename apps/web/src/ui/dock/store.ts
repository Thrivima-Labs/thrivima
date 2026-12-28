/**
 * The dock's state outside React: which panels are registered and which one
 * the user opened. Panels come and go with the tab that registers them, so the
 * opened id is kept even while its panel is away; switching back to the tab
 * shows it again instead of losing the user's choice.
 */
import type { DockPanelDef } from "./types";

const GROUP_RANK: Record<DockPanelDef["group"], number> = { tab: 0, document: 1 };

export class DockStore {
  private panels = new Map<string, () => DockPanelDef>();
  private requested: string | null;
  private version = 0;
  private listeners = new Set<() => void>();
  /** Set by open(); the host moves focus into that panel once and clears it. */
  focusRequest: string | null = null;

  constructor(
    initial: string | null = null,
    /** Id of the host element, for the rail buttons' aria-controls. */
    readonly hostId = "gc-dock-host",
    /** Called when the user opens or closes a panel, never for registration. */
    private readonly onChange?: (active: string | null) => void,
  ) {
    this.requested = initial;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  /** Re-renders the rail and host, e.g. after a panel's badge or content changed. */
  notify(): void {
    this.version++;
    for (const l of [...this.listeners]) l();
  }

  /** `get` returns the latest definition; the returned function unregisters it. */
  register(id: string, get: () => DockPanelDef): () => void {
    this.panels.set(id, get);
    this.notify();
    return () => {
      if (this.panels.get(id) !== get) return;
      this.panels.delete(id);
      this.notify();
    };
  }

  get(id: string): DockPanelDef | null {
    return this.panels.get(id)?.() ?? null;
  }

  /** Rail order: tab panels, then document panels, each by `order`, then label. */
  list(): DockPanelDef[] {
    return [...this.panels.values()]
      .map((get) => get())
      .sort((a, b) => GROUP_RANK[a.group] - GROUP_RANK[b.group] || a.order - b.order || a.label.localeCompare(b.label));
  }

  get active(): string | null {
    return this.requested != null && this.panels.has(this.requested) ? this.requested : null;
  }

  open(id: string): void {
    if (this.requested === id && this.active === id) return;
    this.requested = id;
    this.focusRequest = id;
    this.onChange?.(this.requested);
    this.notify();
  }

  close(): void {
    if (this.requested == null) return;
    this.requested = null;
    this.focusRequest = null;
    this.onChange?.(null);
    this.notify();
  }

  toggle(id: string): void {
    if (this.active === id) this.close();
    else this.open(id);
  }
}
