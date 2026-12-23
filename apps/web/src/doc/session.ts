/**
 * Document sessions. UI code talks only to `DocSession`; two implementations:
 * - LocalSession: single-user, persisted in localStorage (works offline / without a server)
 * - RemoteSession: server-sequenced real-time collaboration over WebSocket
 *   (optimistic local apply + rebase of pending ops on remote ops).
 */
import { entryOpSummary, rewordLive } from "../collab/entryWords";
import { local } from "../kernel/local";
import type { CameraState, Collaborator, Document, HistoryEntry, Op } from "./types";

export interface SimWsParticipant {
  client: number;
  id: string;
  name: string;
  color: string;
  is_bridge: boolean;
  can_edit?: boolean;
}

export interface SimWsContact {
  pos: [number, number, number];
  normal: [number, number, number];
  force: number;
  geom_a?: string;
  geom_b?: string;
  geomA?: string;
  geomB?: string;
}

export interface SimWsExtraGeom {
  type?: "sphere" | "box" | "arrow" | "line" | "capsule";
  pos?: [number, number, number];
  to?: [number, number, number];
  size?: [number, number, number] | number;
  quat?: [number, number, number, number];
  rgba?: [number, number, number, number];
  label?: string;
}

export interface SimWsStatePayload {
  time: number;
  playing?: boolean;
  body_poses?: number[];
  qpos?: number[];
  qvel?: number[];
  ctrl?: number[];
  com?: [number, number, number];
  contacts?: SimWsContact[];
  camera?: CameraState;
  extra_geoms?: SimWsExtraGeom[];
  telemetry?: Record<string, unknown>;
}

export type SimWsControlAction =
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "reset"; playing?: boolean; keyframe?: number }
  | { kind: "step"; steps?: number }
  | { kind: "set_ctrl"; index?: number; actuator?: number | string; value?: number; ctrl?: number[] }
  | {
      kind: "perturb";
      body?: number | string;
      body_index?: number;
      force?: [number, number, number];
      torque?: [number, number, number];
      wrench?: [number, number, number, number, number, number];
      target?: [number, number, number];
      clear?: boolean;
      duration?: number;
    };

export type SimWsIncoming =
  | {
      t: "sim_roles";
      tab: string;
      controller: SimWsParticipant | null;
      queue?: SimWsParticipant[];
      spectators?: SimWsParticipant[];
      spectator_count?: number;
      max_spectators?: number;
      bridge_connected?: boolean;
      role?: "controller" | "spectator" | "queued";
    }
  | { t: "sim_state"; tab: string; seq: number; client?: number; payload: SimWsStatePayload }
  | { t: "sim_control"; tab: string; client?: number; action: SimWsControlAction | string }
  | { t: "sim_full"; tab: string; reason?: string; error?: string; role?: string; spectators?: number; max_spectators?: number };

export type SimWsOutgoing =
  | { t: "sim_join"; tab: string; is_bridge?: boolean }
  | { t: "sim_leave"; tab: string }
  | { t: "sim_request_control"; tab: string }
  | { t: "sim_leave_queue"; tab: string }
  | { t: "sim_release_control"; tab: string }
  | { t: "sim_steal_control"; tab: string }
  | { t: "sim_config"; tab: string; max_spectators: number }
  | { t: "sim_state"; tab: string; seq: number; payload: SimWsStatePayload }
  | { t: "sim_state_ack"; tab: string; seq: number }
  | { t: "sim_control"; tab: string; action: SimWsControlAction };

export type Listener = () => void;

export interface ApplyOptions {
  label?: string;
}

/** A label as history keeps it: one line, at most 200 characters (the server's rule). */
export function cleanLabel(label: string | undefined): string | undefined {
  const line = label?.split(/\s+/).filter(Boolean).join(" ");
  if (!line) return undefined;
  const chars = [...line];
  return chars.length <= 200 ? line : `${chars.slice(0, 199).join("").trimEnd()}…`;
}

export interface DocSession {
  readonly kind: "local" | "remote";
  doc(): Document;
  role(): "owner" | "editor" | "commenter" | "viewer";
  /**
   * Apply an edit (optimistically). Returns false if it failed locally.
   * `label` names it in history instead of the generated summary
   * ("Assistant: added 4 holes").
   */
  apply(op: Op, opts?: ApplyOptions): boolean;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  history(): HistoryEntry[];
  collaborators(): Collaborator[];
  setPresence(data: Collaborator["presence"]): void;
  subscribe(l: Listener): () => void;
  /** Connection state for the status indicator. */
  status(): "local" | "connecting" | "live" | "offline";
  /**
   * True while edits made here wait for the server to acknowledge them
   * (W1 "Saving…"); subscribers are notified when it changes. Always false
   * for a local session, which saves as it applies.
   */
  saving(): boolean;
  /** Live WebSocket client ID for multi-viewer simulation roles (0 in local mode). */
  clientId?(): number;
  /** Send a `sim_*` live simulation WebSocket frame (false when local or offline). */
  sendSim?(msg: SimWsOutgoing): boolean;
  /** Subscribe to incoming `sim_*` WebSocket frames without triggering document re-renders. */
  onSimMessage?(cb: (msg: SimWsIncoming) => void): () => void;
  close(): void;
}

export function summarize(op: Op, doc: Document): string {
  const fname = (tab: string, f: string) => {
    const t = doc.tabs[tab];
    return t?.kind.type === "part_studio" ? (t.kind.features[f]?.name ?? f) : f;
  };
  switch (op.op) {
    case "add_feature": return `Added ${op.feature.name}`;
    case "delete_feature": return `Deleted ${fname(op.tab, op.feature)}`;
    case "rename_feature": return `Renamed to ${op.name}`;
    case "set_suppressed": return `${op.suppressed ? "Suppressed" : "Unsuppressed"} ${fname(op.tab, op.feature)}`;
    case "set_param": {
      const v = op.value;
      const s = v == null ? "default" : v.t === "expr" || v.t === "text" || v.t === "choice" ? String(v.v) : v.t === "bool" ? (v.v ? "on" : "off") : v.t === "refs" ? `${v.v.length} selected` : "edited";
      return `${fname(op.tab, op.feature)}: ${op.key.replace(/_/g, " ")} → ${s.length > 40 ? s.slice(0, 40) + "…" : s}`;
    }
    case "move_feature": return `Reordered ${fname(op.tab, op.feature)}`;
    case "set_variable": return op.expr == null ? `Removed variable ${op.name}` : `${op.name} = ${op.expr}`;
    case "set_doc_variable": return op.expr == null ? `Removed document variable ${op.name}` : `Document variable ${op.name} = ${op.expr}`;
    case "set_scad_source": return `Edited ${doc.tabs[op.tab]?.name ?? "code"}`;
    case "set_config_value": return op.name ? `Configuration ${op.configuration}: ${op.name} = ${op.expr ?? "default"}` : `Added configuration ${op.configuration}`;
    case "set_entry": return `${doc.tabs[op.tab]?.name ?? ""}: ${op.value == null ? "removed" : "set"} ${op.collection.replace(/s$/, "")} ${(op.value as { name?: string } | null)?.name ?? op.id}`;
    case "create_tab": return `Added tab ${op.tab.name}`;
    case "delete_tab": return `Deleted tab ${doc.tabs[op.tab]?.name ?? ""}`;
    case "rename_tab": return `Renamed tab to ${op.name}`;
    case "move_tab": return "Reordered tabs";
    case "batch": return op.ops.length === 1 ? summarize(op.ops[0], doc) : `${op.ops.length} changes`;
  }
}

// ---------------------------------------------------------------- local

interface LocalRecord {
  seq: number;
  time: number;
  op: Op;
  inverse: Op;
  summary: string;
  undoOf?: number;
}

/** What a guest's design is in this browser. `stamp` comes first: it says which save this is without parsing all of it. */
interface Stored {
  stamp?: string;
  doc: Document;
  records: LocalRecord[];
}
const stampOf = (raw: string): string | null => /^\{"stamp":"([^"]+)"/.exec(raw)?.[1] ?? null;

/** Edits kept for Undo; and where that much no longer fits, the last few, so that the design itself still does. */
const MOST_RECORDS = 2000;
const FEWEST_RECORDS = 5;

/** Safari, Chrome and Firefox each name it a little differently; storage that is switched off is not storage that is full. */
const isFull = (e: unknown) => /quota/i.test((e as Error | null)?.name ?? "");

/**
 * How the last save went: "little" is all of the design and only its last edits, "none" is not at all, so what was
 * done since the save before lives only as long as the page.
 */
export type SaveRoom = "enough" | "little" | "none";

/**
 * A design may be open in two tabs. Each keeps it whole, so the last to save used to erase what the other had done.
 * Now every save has a stamp, and a tab that finds another's (`behind`) never writes over it: the page says so
 * (shell/local/saveNotices.ts) and `showNewest` takes it. An edit made here before that goes on top of the newest.
 */
export class LocalSession implements DocSession {
  readonly kind = "local" as const;
  private current: Document;
  private records: LocalRecord[] = [];
  private undone = new Set<number>();
  private redoStack: Op[] = [];
  private listeners = new Set<Listener>();
  /** The save this tab last read or made; null for one without a stamp, or none. */
  private stamp: string | null = null;
  private saveRoom: SaveRoom = "enough";

  constructor(initial: Document, private storageKey = `graphicad.local.${initial.id}`) {
    this.current = initial;
    this.read();
  }

  /** Takes what is stored; false when nothing readable is. */
  private read(): boolean {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return false;
      const { doc, records } = JSON.parse(raw) as Stored;
      this.current = doc ?? this.current;
      this.records = records ?? [];
      this.undone = new Set(this.records.filter((r) => r.undoOf != null).map((r) => r.undoOf!));
      this.stamp = stampOf(raw);
      return true;
    } catch {
      return false;
    }
  }

  private save(most: number): SaveRoom {
    const stamp = makeOpId();
    const stored: Stored = { stamp, doc: this.current, records: this.records.slice(-most) };
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(stored));
      this.stamp = stamp;
    } catch (e) {
      if (isFull(e)) return "none";
    }
    return "enough";
  }

  private persist() {
    this.saveRoom = this.save(MOST_RECORDS);
    if (this.saveRoom === "none" && this.save(FEWEST_RECORDS) === "enough") this.saveRoom = "little";
  }
  private notify() {
    for (const l of this.listeners) l();
  }
  private emit() {
    this.persist();
    this.notify();
  }

  room(): SaveRoom { return this.saveRoom; }

  /** Whether another tab has saved this design since this one last read or saved it. */
  behind(): boolean {
    try {
      const raw = localStorage.getItem(this.storageKey);
      return raw !== null && stampOf(raw) !== this.stamp;
    } catch {
      return false;
    }
  }

  /**
   * Shows what the other tab saved. This one's edits are in it, for the other could only save on top of them; all but
   * those made while the browser was full, and that was said (`room`).
   */
  showNewest(): void {
    if (!this.read()) return;
    this.redoStack = [];
    this.notify();
  }

  doc() { return this.current; }
  role() { return "owner" as const; }
  status() { return "local" as const; }
  saving() { return false; }
  clientId() { return 0; }
  sendSim() { return false; }
  onSimMessage() { return () => {}; }

  private push(op: Op, undoOf?: number, label?: string): boolean {
    try {
      // Assembly, drawing and BOM edits are worded from the entities' old and new values (F31).
      const summary = cleanLabel(label) ?? entryOpSummary(op, this.current) ?? summarize(op, this.current);
      const r = local.docApply<Document, Op>(this.current, op);
      this.current = r.doc;
      this.records.push({ seq: (this.records.at(-1)?.seq ?? 0) + 1, time: Date.now(), op, inverse: r.inverse, summary, undoOf });
      return true;
    } catch (e) {
      console.warn("op rejected", op, e);
      return false;
    }
  }

  apply(op: Op, opts?: ApplyOptions) {
    if (this.behind()) this.showNewest();
    const ok = this.push(op, undefined, opts?.label);
    if (ok) {
      this.redoStack = [];
      this.emit();
    }
    return ok;
  }

  canUndo() {
    return this.records.some((r) => r.undoOf == null && !this.undone.has(r.seq));
  }
  canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    // What was done last is the other tab's edit then, and nobody here has seen it: shown first, not taken back.
    if (this.behind()) return this.showNewest();
    const r = [...this.records].reverse().find((x) => x.undoOf == null && !this.undone.has(x.seq));
    if (!r) return;
    if (this.push(r.inverse, r.seq)) {
      this.undone.add(r.seq);
      this.redoStack.push(r.op);
      this.emit();
    }
  }

  redo() {
    if (this.behind()) return this.showNewest();
    const op = this.redoStack.pop();
    if (op && this.push(op)) this.emit();
  }

  history(): HistoryEntry[] {
    return this.records.map((r) => ({ seq: r.seq, user: "you", time: r.time, summary: r.undoOf ? `Undo: ${this.records.find((x) => x.seq === r.undoOf)?.summary ?? ""}` : r.summary, op: r.op }));
  }
  collaborators() { return []; }
  setPresence() {}
  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }
  close() {}
}

// ---------------------------------------------------------------- remote

function makeOpId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

const FATAL_CLOSE_CODES = new Set([4003, 4004]);

type ServerMsg =
  | {
      t: "snapshot";
      seq: number;
      client: number;
      doc: Document;
      you: { id: string; name: string; color: string };
      users: Collaborator[];
      role: ReturnType<DocSession["role"]>;
      branch?: { id?: string; name?: string; protected?: boolean };
      recent_op_ids?: string[];
      protected?: boolean;
      org_admin?: boolean;
      can_manage?: boolean;
    }
  | { t: "op"; seq: number; user: string; client: number; cseq: number | null; op_id?: string | null; op: Op; summary: string }
  | { t: "ack"; cseq?: number | null; seq?: number; op_id?: string | null; duplicate?: boolean }
  | { t: "reject"; cseq: number; error: string }
  | { t: "error"; error: string; fatal?: boolean }
  | { t: "branch"; name?: string; protected?: boolean }
  | { t: "presence"; client: number; user: string; data: Collaborator["presence"] }
  | { t: "join"; user: Collaborator }
  | { t: "leave"; client: number }
  | { t: "comment"; [k: string]: unknown }
  | { t: "review"; [k: string]: unknown }
  | SimWsIncoming;

interface PendingOp {
  cseq: number;
  opId: string;
  op: Op;
  label?: string;
  base: number;
  /** The WebSocket instance on which this op has already been transmitted. */
  sentWs: WebSocket | null;
}

export class RemoteSession implements DocSession {
  readonly kind = "remote" as const;
  private confirmed: Document;
  private view: Document;
  // `base`: the seq `confirmed` was at when the op was made. The server refuses an op that would re-create an entry
  // deleted after it (a solve that started before the delete), so a re-send after reconnecting keeps the original.
  private pending: PendingOp[] = [];
  private seq = 0;
  private cseq = 1;
  private client = 0;
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private simListeners = new Set<(msg: SimWsIncoming) => void>();
  private hist: HistoryEntry[] = [];
  private users = new Map<number, Collaborator>();
  private myRole: ReturnType<DocSession["role"]> = "viewer";
  private branchProtectedFromServer: boolean | null = null;
  private fallbackProtected = false;
  private serverCanManage: boolean | null = null;
  private fallbackCanManage = false;
  private state: "connecting" | "live" | "offline" = "connecting";
  private closed = false;
  private terminalErr: string | null = null;
  private retry = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPresence = 0;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  onComment?: (msg: unknown) => void;
  /** A design review of the document changed (`{"t": "review", event, review, verdict?}`). */
  onReview?: (msg: unknown) => void;
  /** An edit was rejected by the server (`{"t": "reject", cseq, error}`). */
  onReject?: (error: string) => void;
  /** A fatal server error or close code (`4003`/`4004`) ended the session without reconnecting. */
  onError?: (error: string) => void;
  /** The open branch was renamed or its protection flag changed (`{"t": "branch", name, protected}`). */
  onBranch?: (update: { name?: string; protected?: boolean }) => void;

  constructor(private url: string, placeholder: Document) {
    this.confirmed = placeholder;
    this.view = placeholder;
    this.connect();
  }

  private msgChain: Promise<void> = Promise.resolve();

  private connect() {
    if (this.closed || this.terminalErr != null) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.msgChain = Promise.resolve();
    this.state = "connecting";
    this.emit();
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onmessage = (e) => {
      const data = e.data;
      this.msgChain = this.msgChain
        .then(async () => {
          if (this.ws !== ws || this.closed) return;
          const text =
            typeof data === "string"
              ? data
              : await new Response(new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
          if (this.ws !== ws || this.closed) return;
          const msg = JSON.parse(text) as ServerMsg;
          if (!msg || typeof msg !== "object" || typeof msg.t !== "string") {
            throw new Error("Invalid server message");
          }
          this.onMessage(msg, ws);
        })
        .catch((err) => {
          console.error("ws message failed", err);
          if (this.ws === ws && !this.closed && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            ws.close();
          }
        });
    };
    ws.onclose = (ev?: CloseEvent) => {
      if (this.closed || this.ws !== ws) return;
      this.state = "offline";
      if (this.terminalErr != null) {
        this.emit();
        return;
      }
      const code = typeof ev?.code === "number" ? ev.code : undefined;
      if (code != null && FATAL_CLOSE_CODES.has(code)) {
        const msg = ev?.reason || (code === 4003 ? "Access to this document was revoked" : "This branch or document no longer exists");
        this.terminalErr = msg;
        this.onError?.(msg);
        this.emit();
        return;
      }
      this.emit();
      // Reconnect with backoff; pending ops are re-sent after the new snapshot.
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, delay);
    };
  }

  private send(m: unknown): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(m));
      return true;
    }
    return false;
  }

  private sendPending(p: PendingOp) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        t: "op",
        cseq: p.cseq,
        op_id: p.opId,
        op: p.op,
        base: p.base,
        ...(p.label ? { label: p.label } : {}),
      }),
    );
    p.sentWs = this.ws;
  }

  private rebuildView() {
    let d = this.confirmed;
    const keep: PendingOp[] = [];
    for (const p of this.pending) {
      try {
        d = local.docApply<Document, Op>(d, p.op).doc;
        keep.push(p);
      } catch {
        /* conflicts with a remote edit: drop it (server will reject it too) */
      }
    }
    this.pending = keep;
    this.view = d;
  }

  private onMessage(m: ServerMsg, ws: WebSocket) {
    switch (m.t) {
      case "snapshot": {
        this.retry = 0;
        this.confirmed = m.doc;
        this.seq = m.seq;
        this.client = m.client;
        this.myRole = m.role;
        const snapProtected = typeof m.branch?.protected === "boolean" ? m.branch.protected : m.protected;
        if (typeof snapProtected === "boolean") this.branchProtectedFromServer = snapProtected;
        if (typeof m.can_manage === "boolean") this.serverCanManage = m.can_manage;
        else if (typeof m.org_admin === "boolean") this.serverCanManage = m.role === "owner" || m.org_admin;
        const prevUsers = this.users;
        this.users = new Map(
          m.users
            .filter((u) => u.client !== m.client)
            .map((u) => {
              const presence = u.presence ?? prevUsers.get(u.client)?.presence;
              return [u.client, presence !== undefined ? { ...u, presence } : u];
            }),
        );
        this.state = "live";
        if (Array.isArray(m.recent_op_ids) && m.recent_op_ids.length > 0) {
          const seen = new Set(m.recent_op_ids);
          this.pending = this.pending.filter((p) => !seen.has(p.opId));
        }
        this.rebuildView();
        // Only send ops that have not already been transmitted on this same WebSocket
        // (avoids duplicating in-flight ops when a lag-resync snapshot arrives mid-flight).
        for (const p of this.pending) {
          if (p.sentWs !== ws) this.sendPending(p);
        }
        break;
      }
      case "op": {
        const before = this.confirmed;
        try {
          this.confirmed = local.docApply<Document, Op>(this.confirmed, m.op).doc;
          this.seq = m.seq;
        } catch (e) {
          console.error("server op failed to apply locally; resync", e);
          if (this.ws === ws && !this.closed && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            ws.close();
          }
          return;
        }
        if ((m.client === this.client && m.cseq != null) || m.op_id != null) {
          this.pending = this.pending.filter(
            (p) => !((m.client === this.client && m.cseq != null && p.cseq === m.cseq) || (m.op_id != null && p.opId === m.op_id)),
          );
        }
        // The server's line for an entity edit, in words until its history page names it the same way (F31).
        const summary = rewordLive(m.summary, m.op, before) ?? m.summary;
        this.hist.push({ seq: m.seq, user: m.user, time: Date.now(), summary, op: m.op });
        this.rebuildView();
        break;
      }
      case "ack":
        if (m.cseq != null || m.op_id != null) {
          this.pending = this.pending.filter(
            (p) => !((m.cseq != null && p.cseq === m.cseq) || (m.op_id != null && p.opId === m.op_id)),
          );
          this.rebuildView();
        }
        break;
      case "reject":
        this.pending = this.pending.filter((p) => p.cseq !== m.cseq);
        this.rebuildView();
        console.warn("edit rejected:", m.error);
        this.onReject?.(m.error);
        break;
      case "error": {
        const msg = m.error || "Connection closed by server";
        if (m.fatal === false) {
          console.warn("ws error:", msg);
          return;
        }
        this.terminalErr = msg;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.state = "offline";
        if (this.ws === ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
          ws.close();
        }
        this.onError?.(msg);
        break;
      }
      case "branch":
        if (typeof m.protected === "boolean") this.branchProtectedFromServer = m.protected;
        this.onBranch?.({ name: m.name, protected: m.protected });
        break;
      case "presence": {
        const u = this.users.get(m.client);
        if (u) this.users.set(m.client, { ...u, presence: m.data });
        break;
      }
      case "join":
        if (m.user.client !== this.client) this.users.set(m.user.client, m.user);
        break;
      case "leave":
        this.users.delete(m.client);
        break;
      case "comment":
        this.onComment?.(m);
        return;
      case "review":
        this.onReview?.(m);
        return;
      case "sim_roles":
      case "sim_state":
      case "sim_control":
      case "sim_full":
        for (const l of this.simListeners) l(m);
        return;
    }
    this.emit();
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  /** Sync document-level hints (branch protection / org-admin management) until server frames provide them. */
  setAccessHints(hints: { branchProtected?: boolean; canManage?: boolean }) {
    let changed = false;
    if (typeof hints.branchProtected === "boolean" && this.fallbackProtected !== hints.branchProtected) {
      this.fallbackProtected = hints.branchProtected;
      changed = true;
    }
    if (typeof hints.canManage === "boolean" && this.fallbackCanManage !== hints.canManage) {
      this.fallbackCanManage = hints.canManage;
      changed = true;
    }
    if (changed) this.emit();
  }

  branchProtectedOverride(): boolean | null { return this.branchProtectedFromServer; }
  isBranchProtected(): boolean { return this.branchProtectedFromServer ?? this.fallbackProtected; }
  serverCanManageFlag(): boolean | null { return this.serverCanManage; }
  canManage(): boolean { return this.myRole === "owner" || (this.serverCanManage ?? this.fallbackCanManage); }
  terminalError(): string | null { return this.terminalErr; }

  doc() { return this.view; }
  role() { return this.myRole; }
  status() { return this.state; }
  // Every change to `pending` (apply, ack, reject, rebase) ends in emit(), so subscribers see this flip.
  saving() { return this.pending.length > 0; }
  clientId() { return this.client; }
  sendSim(msg: SimWsOutgoing): boolean {
    if (this.closed || this.terminalErr != null) return false;
    return this.send(msg);
  }
  onSimMessage(cb: (msg: SimWsIncoming) => void): () => void {
    this.simListeners.add(cb);
    return () => {
      this.simListeners.delete(cb);
    };
  }

  private canMutate(): boolean {
    if (this.closed || this.terminalErr != null) return false;
    if (this.myRole !== "owner" && this.myRole !== "editor") return false;
    if (this.isBranchProtected() && !this.canManage()) return false;
    return true;
  }

  apply(op: Op, opts?: ApplyOptions) {
    if (!this.canMutate()) return false;
    try {
      this.view = local.docApply<Document, Op>(this.view, op).doc;
    } catch (e) {
      console.warn("op rejected locally", e);
      return false;
    }
    const cseq = this.cseq++;
    const opId = makeOpId();
    const label = cleanLabel(opts?.label);
    const base = this.seq;
    const entry: PendingOp = { cseq, opId, op, base, ...(label ? { label } : {}), sentWs: null };
    this.pending.push(entry);
    this.sendPending(entry);
    this.emit();
    return true;
  }
  undo() {
    if (!this.canUndo()) return;
    this.send({ t: "undo", cseq: this.cseq++ });
  }
  redo() {
    if (!this.canRedo()) return;
    this.send({ t: "redo", cseq: this.cseq++ });
  }
  canUndo() { return this.state === "live" && this.canMutate(); }
  canRedo() { return this.state === "live" && this.canMutate(); }
  history() { return this.hist; }
  collaborators() { return [...this.users.values()]; }
  setPresence(data: Collaborator["presence"]) {
    if (this.closed || this.terminalErr != null) return;
    // ≤ 20 Hz, trailing call guaranteed.
    const now = performance.now();
    const go = () => {
      this.presenceTimer = null;
      if (this.closed || this.terminalErr != null) return;
      this.lastPresence = performance.now();
      this.send({ t: "presence", data });
    };
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    if (now - this.lastPresence > 50) go();
    else this.presenceTimer = setTimeout(go, 50);
  }
  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }
  close() {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.presenceTimer) {
      clearTimeout(this.presenceTimer);
      this.presenceTimer = null;
    }
    this.ws?.close();
  }

  /**
   * Closes once the server has every edit made here. Leaving a document right
   * after an edit while the connection is down would otherwise drop it. Gives
   * up after `ms`, so a server that never answers does not keep a socket open.
   */
  closeWhenSaved(ms = 60_000) {
    if (this.closed) return;
    if (!this.pending.length || this.terminalErr != null) return this.close();
    const done = () => {
      off();
      clearTimeout(timer);
      this.close();
    };
    const off = this.subscribe(() => {
      if (!this.pending.length || this.terminalErr != null) done();
    });
    const timer = setTimeout(done, ms);
  }
}
