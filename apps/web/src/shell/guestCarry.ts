/**
 * A guest's designs come with them into their account.
 *
 * What a guest makes lives in this browser (guest.tsx, local/localDocs.ts), so signing up led to an empty account
 * with the design they were making gone from view. Right after a guest session ends in a sign-in (`guestLeft`),
 * ServerApp calls `bringGuestDesigns` behind one line of text and then opens the design they had been on.
 *
 * - Copies: nothing in this browser is changed or deleted, so what fails is still there under Continue as guest.
 * - Once: `graphicad.guestCarried` remembers each design by its local id, so doing this again adds no duplicates.
 *   A page closed halfway goes on with the document it had begun.
 * - Every edit is an op, as everywhere: a blank document, `create_tab` for each tab, then the last few edits one by
 *   one. Without those the account's Undo, which is always within reach on a phone, would take away the whole tab.
 * - Every kind of tab goes. A tab the server refuses (a plan's limit, a kind it does not know) stays behind and is
 *   named; so is a design, and the others still go. Earlier history stays in this browser.
 * - A design with nothing in it goes too when something was asked in it: a request that was stopped by the sign-in, or
 *   went wrong before it, is there with its words and the way to try again.
 */
import { chatKeyOf, chatList, bindItem, openChat, startNewChat } from "../ai/agent/chats";
import { docFingerprint } from "../ai/agent/changes";
import { type ChatEntry, loadConversation, saveConversation } from "../ai/agent/conversation";
import { phoneDrafts, seenIn, storedDraft, storeDraft } from "../ai/agent/phoneStatus";
import { keepDraftForLater, takeKeptDraft } from "../ai/agent/PlatformLimit";
import { requestsOver } from "../ai/agent/unfinished";
import { api, ApiError, type ApiOptions } from "../api/http";
import type { DocDetail, Me } from "../api/types";
import { type Document, type Op, orderedTabs } from "../doc/types";
import { phrase, sentences, t, tn } from "../i18n";
import { loadLocalKernel, local } from "../kernel/local";
import { guestDesignsAre, guestLeft, guestPlace } from "./guest";
import { listLocalDocs, loadLocalDocument, localDocName, newSingleTabDocument } from "./local/localDocs";
import { createServerDocument, ensureProject, head, postOp } from "./server/docs";

const MOST = 20;
/** How many of a design's last edits go as edits of their own. */
const STEPS = 5;
/** Nobody waits longer than this for their account: what is left then stays in this browser. */
const TOTAL_MS = 60_000;
const REQUEST_MS = 20_000;

export interface Brought {
  /** Where to go: the design the guest was on; null when there is none to open. */
  path: string | null;
  /** What did not come, and where it is; null when everything did. */
  note: { title: string; description: string } | null;
}

// ---- what was carried before

interface Carried {
  /** The account's document, and whose account. */
  to: string;
  user: string;
  /** The design as it was then, to tell whether it changed since. */
  print?: string;
  /** Begun and not finished. */
  half?: true;
  /** Its chats did not fit. */
  noChats?: true;
  /** When it went. */
  at?: number;
}
const CARRIED_KEY = "graphicad.guestCarried";

function allCarried(): Record<string, Carried> {
  try {
    return (JSON.parse(localStorage.getItem(CARRIED_KEY) ?? "{}") as Record<string, Carried> | null) ?? {};
  } catch {
    return {};
  }
}

function remember(localId: string, c: Carried | null): void {
  const { [localId]: _, ...rest } = allCarried();
  try {
    localStorage.setItem(CARRIED_KEY, JSON.stringify(c ? { ...rest, [localId]: c } : rest));
  } catch {
    /* storage full: at worst it is copied again another time */
  }
}

/** The account's copy of a guest design, for someone signed in at the design's own address (Back after signing up). */
export function accountCopy(localId: string, me: Me): string | null {
  const c = allCarried()[localId];
  return c && !c.half && c.user === me.user.id ? `d/${c.to}/main` : null;
}

// ---- which designs go

/** A local document as it is stored (localDocs.ts, LocalSession). */
interface Kept {
  doc: Document;
  records?: { seq: number; op: Op; inverse: Op; summary: string; undoOf?: number }[];
}
interface Pick {
  id: string;
  name: string;
  raw: string;
  doc: Document;
  /** Nothing is made in it yet, only asked for. */
  empty: boolean;
}

const filled = (o: object | undefined) => !!o && Object.keys(o).length > 0;
const scadOf = (d: Document) => Object.values(d.tabs).map((t) => (t.kind.type === "scad" ? t.kind.source : ""))[0];

/** Whether anything was made in it; a new document's empty Component, or its untouched starter script, is nothing. */
function holdsSomething(d: Document): boolean {
  if (filled(d.variables)) return true;
  return Object.values(d.tabs).some(({ kind: k }) => {
    if (k.type === "scad") return !!k.source.trim() && k.source !== scadOf(newSingleTabDocument("", "scad"));
    if (k.type === "part_studio" && (filled(k.features) || filled(k.variables))) return true;
    return Object.values(k.collections ?? {}).some(filled);
  });
}

/** The words a guest was about to send, left for whichever Assistant opens next. */
function keptWords(): string {
  const words = takeKeptDraft();
  keepDraftForLater(words);
  return words;
}

const itemOf = (docId: string) => `doc:${docId}`;

/** What waits in the message box of a design's open chat. A request whose page went before it could put its words back there has them in the chat. */
function boxWords(docId: string): string {
  const item = itemOf(docId);
  const key = chatKeyOf(item, openChat(item));
  const last = loadConversation(key).at(-1);
  return (phoneDrafts.get(key) ?? storedDraft(key)) || (last?.role === "user" ? last.content : last?.lost ? (last.retryPrompt ?? "") : "");
}

/** The one they left first, then the newest. An empty one goes if they had asked for something in it. */
function pickDesigns(leftId: string | null, words: string, unreadable: string[]): Pick[] {
  const done = allCarried();
  const out: Pick[] = [];
  const all = listLocalDocs().filter((d) => !d.trashed && (!done[d.id] || done[d.id].half));
  for (const m of [...all.filter((d) => d.id === leftId), ...all.filter((d) => d.id !== leftId)]) {
    const name = [...(m.name.trim() || "Untitled document")].slice(0, 200).join("");
    try {
      const raw = localStorage.getItem(`graphicad.local.${m.id}`);
      if (!raw) continue;
      const { doc } = JSON.parse(raw) as Kept;
      const asked = chatList(itemOf(m.id)).length > 0 || (m.id === leftId && !!words);
      const empty = !holdsSomething(doc);
      if (asked || !empty) out.push({ id: m.id, name, raw, doc, empty });
    } catch {
      unreadable.push(name);
    }
  }
  return out;
}

// ---- one design

type Limits = () => ApiOptions;
const statusOf = (e: unknown) => (e instanceof ApiError ? e.status : 0);
/** The server's answer is no, whatever is tried again; anything else (offline, a timeout, a server error) may pass. */
const refused = (e: unknown) => statusOf(e) >= 400 && statusOf(e) < 500 && ![401, 408, 429].includes(statusOf(e));

/** The design before its last few edits, and those edits: undone ones left out, as Undo in this browser leaves them. */
function lastSteps({ doc, records = [] }: Kept): { base: Document; steps: { op: Op; summary: string }[] } {
  const undone = new Set(records.map((r) => r.undoOf));
  const steps = records.filter((r) => r.undoOf == null && !undone.has(r.seq)).slice(-STEPS);
  try {
    return { base: steps.reduceRight((d, r) => local.docApply<Document, Op>(d, r.inverse).doc, doc), steps };
  } catch {
    return { base: doc, steps: [] };
  }
}

/** Edits the account's document from `have` to `want`, whole tabs at a time. Tabs it won't take land in `out`. */
async function settle(to: string, have: Document, want: Document, out: Map<string, unknown>, limits: Limits): Promise<void> {
  for (const name of Object.keys({ ...have.variables, ...want.variables })) {
    const expr = want.variables?.[name] ?? null;
    if ((have.variables?.[name] ?? null) !== expr) await postOp(to, { op: "set_doc_variable", name, expr }, undefined, limits());
  }
  for (const id of Object.keys(have.tabs)) if (!want.tabs[id]) await postOp(to, { op: "delete_tab", tab: id }, undefined, limits());
  for (const tab of orderedTabs(want)) {
    const there = have.tabs[tab.id];
    if (out.has(tab.id) || (there && JSON.stringify(there) === JSON.stringify(tab))) continue;
    const create: Op = { op: "create_tab", tab };
    try {
      await postOp(to, there ? { op: "batch", ops: [{ op: "delete_tab", tab: tab.id }, create] } : create, undefined, limits());
    } catch (e) {
      if (!refused(e)) throw e;
      out.set(tab.id, e);
    }
  }
}

/** Copies one design into the account; returns its document. Rejects when none of it could go, leaving nothing half made. */
async function carry(me: Me, p: Pick, projectId: string, limits: Limits, said: string[]): Promise<{ to: string; out: Map<string, unknown> }> {
  const rec = allCarried()[p.id];
  // Begun before the page was closed: go on with that document, if it is still there.
  const begun = rec?.half && rec.user === me.user.id ? await head(rec.to, limits()).catch((e) => (refused(e) ? null : Promise.reject(e))) : null;
  const to = begun ? rec.to : (await createServerDocument(me, { name: p.name, template: "blank", projectId }, limits())).id;
  remember(p.id, { to, user: me.user.id, half: true });
  // A drawing or an assembly names the document it is in.
  const kept = JSON.parse(p.raw.replaceAll(`"${p.id}"`, `"${to}"`)) as Kept;
  const { base, steps } = begun ? { base: kept.doc, steps: [] } : lastSteps(kept);
  const out = new Map<string, unknown>();
  try {
    await settle(to, begun ?? { ...base, tabs: {}, variables: {} }, base, out, limits);
    // Edits to a tab that stayed behind would be refused too: then, or when one is, the tabs go as they ended up.
    let whole = !steps.length || !out.size;
    for (const s of whole ? steps : []) {
      whole = await postOp(to, s.op, s.summary, limits()).then(() => true, (e) => (refused(e) ? false : Promise.reject(e)));
      if (!whole) break;
    }
    if (!whole) await settle(to, await head(to, limits()), kept.doc, out, limits);
    const refusals = [...out.values()];
    if (refusals.length && refusals.length === Object.keys(kept.doc.tabs).length) throw refusals[0];
  } catch (e) {
    // Half a design in the account would pass for the real one. If this fails too, the next time goes on with it.
    await api("DELETE", `/documents/${to}`, undefined, limits()).then(() => remember(p.id, null), () => undefined);
    throw e;
  }
  remember(p.id, { to, user: me.user.id, print: docFingerprint(p.doc), at: Date.now() });
  for (const [id, e] of out) said.push(t(statusOf(e) === 402 ? "carry.tabFull" : "carry.tabFailed", { tab: p.doc.tabs[id]?.name ?? id, name: p.name }));
  return { to, out };
}

// ---- its chats

/**
 * The chat without the guest limit that ended it: an account has its own, and "Sign up free" is done. One that was
 * stopped half-way goes on there: signing up for the coins to finish it is the likeliest reason to be here.
 */
function asAccount(entries: readonly ChatEntry[], words: string): ChatEntry[] {
  const out: ChatEntry[] = [];
  for (const e of entries) {
    if (!e.limit || !(e.limit.tier === "guest" || e.limit.signup)) out.push(e);
    else if (e.changes) out.push({ ...e, limit: undefined, retryPrompt: undefined, continuePrompt: e.continuePrompt ?? e.retryPrompt });
    // The request it stopped is back in the message box: it would show twice.
    else if (out.at(-1)?.role === "user" && out.at(-1)!.content.trim() === words.trim()) out.pop();
  }
  return out;
}

/** conversation.ts makes room by dropping old chats, and a guest's have no other copy: only what fits goes along. */
function fits(text: string): boolean {
  const probe = "graphicad.guestCarry.probe";
  try {
    localStorage.setItem(probe, text);
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/** The design's chats, each as a new chat of the account's document, which chats.ts then saves to the account. `words`: in the open one's box; `kept`: they wait for the Assistant that opens next, not in this one. */
function carryChats(from: string, to: string, words: string, kept: boolean): void {
  const [was, now] = [itemOf(from), itemOf(to)];
  const list = chatList(was);
  if (!list.length) return;
  bindItem(now, to);
  // Oldest first and the open one last: the chat started last is the one that shows.
  const open = openChat(was);
  for (const id of [...list.map((c) => c.id).filter((id) => id !== open).reverse(), open]) {
    const entries = asAccount(loadConversation(chatKeyOf(was, id)), words);
    if (!entries.length && id !== open) continue;
    if (!fits(JSON.stringify(entries))) throw new Error("no room");
    const key = chatKeyOf(now, startNewChat(now));
    if (entries.length) saveConversation(key, entries);
    if (id !== open) continue;
    if (!kept) storeDraft(key, words);
    // The sign-in stopped it, so its card has not been seen yet, whatever else is in the design.
    if (entries.at(-1)?.lost) seenIn(key, entries.slice(0, -1));
  }
}

// ---- all of them

const names = (l: readonly string[]) => {
  const q = l.slice(0, l.length > 3 ? 2 : 3).map((name) => t("carry.quoted", { name }));
  const more = l.length - q.length;
  const comma = t("carry.comma");
  if (more) return t("carry.andMore", { names: q.join(comma), n: more });
  return q.length > 1 ? t("carry.and", { names: q.slice(0, -1).join(comma), last: q.at(-1)! }) : q.join("");
};

function abortAfter(ms: number): AbortSignal {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

async function bring(me: Me): Promise<Brought> {
  if (!guestLeft()) return { path: null, note: null };
  // What was being made stops with the guest session, here and in another tab: its words are back and its coins too by
  // then, and what it had just finished is copied.
  await requestsOver(3000);
  // Read after that: the design it was making is the one to open, if they were on none (heldSessions.ts).
  const left = guestLeft();
  if (!left) return { path: null, note: null };
  const until = Date.now() + TOTAL_MS;
  const limits: Limits = () => ({ signal: abortAfter(Math.max(1000, Math.min(REQUEST_MS, until - Date.now()))) });
  const failed: string[] = [];
  const full: string[] = [];
  const said: string[] = [];
  let path: string | null = null;
  const openAt = (to: string, tab: string | null) => `d/${to}/main${tab ? `/${tab}` : ""}`;

  // The words in the message box go wherever they land: on a phone the box keeps them, elsewhere "Sign up free" does.
  if (left.doc && !keptWords()) keepDraftForLater(boxWords(left.doc));
  const words = keptWords();

  // Brought another time: open that copy, which they may have worked on since, and leave it as it is.
  const before = left.doc ? allCarried()[left.doc] : undefined;
  if (left.doc && before && !before.half) {
    const name = localDocName(left.doc) ?? phrase("Your design");
    if (before.user !== me.user.id) said.push(t("carry.otherAccount", { name }));
    else if (await api<DocDetail>("GET", `/documents/${before.to}`, undefined, limits()).then((d) => d.trashed_at != null, refused)) said.push(t("carry.gone", { name, place: guestPlace() }));
    else {
      path = openAt(before.to, left.tab);
      const now = loadLocalDocument(left.doc);
      if (now && docFingerprint(now) !== before.print) said.push(t("carry.changed", { name, place: guestPlace() }));
    }
  }

  const all = pickDesigns(left.doc, words, failed);
  // Only the last edits need it (lastSteps); a design goes without them if it won't load.
  if (all.length) await Promise.race([loadLocalKernel().catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
  let projectId: string | undefined;
  const came = new Map<string, string>();
  // Where a plan has little room, what is made goes before what was only asked for.
  const later = (p: Pick) => p.empty && p.id !== left.doc;
  for (const p of [...all.filter((p) => !later(p)), ...all.filter(later)].slice(0, MOST)) {
    // A plan with no room says so once for all of them.
    if (full.length || Date.now() > until) {
      (full.length ? full : failed).push(p.name);
      continue;
    }
    try {
      projectId ??= await ensureProject(me, undefined, limits());
      const { to, out } = await carry(me, p, projectId, limits, said);
      came.set(p.id, to);
      if (p.id === left.doc) path = openAt(to, left.tab && p.doc.tabs[left.tab] && !out.has(left.tab) ? left.tab : null);
      try {
        const first = p.id === left.doc;
        carryChats(p.id, to, first ? words : boxWords(p.id), first);
      } catch {
        // Only here then: it stays when they sign out (signedOut.ts).
        remember(p.id, { ...allCarried()[p.id]!, noChats: true });
        said.push(t("carry.chat", { name: p.name }));
      }
    } catch (e) {
      (statusOf(e) === 402 ? full : failed).push(p.name);
    }
  }

  // The account's home lists what was opened, and opening is what this request counts as: newest last, so it is on top.
  for (const { id } of [...all].reverse()) if (came.has(id)) await api("GET", `/documents/${came.get(id)}`, undefined, limits()).catch(() => undefined);

  const older = all.length - MOST;
  const lines = [
    full.length ? t("carry.noRoom", { names: names(full) }) : "",
    failed.length ? t("carry.failed", { names: names(failed) }) : "",
    older > 0 ? tn("carry.older", older) : "",
    ...said,
  ].filter(Boolean);
  return { path, note: lines.length ? { title: "Not everything came along", description: sentences(...lines, phrase("Nothing is lost."), guestDesignsAre()) } : null };
}

let running: Promise<Brought> | null = null;

/** Copies the designs of the guest session that just ended into `me`'s account. Never rejects; one run at a time. */
export function bringGuestDesigns(me: Me): Promise<Brought> {
  running ??= bring(me)
    .catch(() => ({ path: null, note: { title: "Your designs didn't come along", description: sentences(phrase("Nothing is lost."), guestDesignsAre()) } }))
    .finally(() => {
      running = null;
    });
  return running;
}
