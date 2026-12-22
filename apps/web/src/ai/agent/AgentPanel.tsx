/**
 * The Assistant dock panel: a chat that changes the Component through the
 * validated, verified tool engine. While it works the steps appear live and
 * the canvas shows a preview; when it finishes the changes land as one undo
 * step with a change card (Undo, Show in tree). Stop discards everything.
 * Loaded lazily: none of this is in the Component's first load.
 */
import { phrase } from "../../i18n";
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  AudioLines,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleHelp,
  Copy,
  History,
  Info,
  ListTree,
  Mic,
  Paperclip,
  Pencil,
  PhoneOff,
  Plus,
  RotateCcw,
  ScanEye,
  Send,
  Upload,
  Settings2,
  Sparkles,
  Square,
  SquarePen,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, lazy, type ReactElement, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  Badge,
  Button,
  Collapsible,
  ContextMenu,
  copyText,
  EmptyState,
  friendlyError,
  IconButton,
  Menu,
  Popover,
  Select,
  Spinner,
  Textarea,
  toast,
  useDock,
  type BadgeTone,
  type MenuItem,
} from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { featureKindIcon } from "../../ui/icons/cad/core/catalog";
import { onAssistantAsk, type AssistantAsk } from "../ask";
import { buildViewContext, type ViewContext } from "@graphicad/ai-core";
import { getActiveViewport } from "../../viewport/active";
import { fileBlob } from "../../media/images";
import { formatAnnotationsContext, mergeAnnotationsIntoContext, type AnnotationItem } from "./annotations";
import type { CaptureAnnotatorProps, CaptureAnnotatorResult } from "./CaptureAnnotator";
import { FeaCard } from "./FeaCard";
import { getStoredFea, requestFeaAutoLoad } from "../../partstudio/analysis/feaStore";
import { setAnalysisState } from "../../partstudio/analysis/state";
import { Markdown } from "../Markdown";

const CaptureAnnotator = lazy(() => import("./CaptureAnnotator"));
import { isGemini, isPlatform, loadAiSettings, loadBrowserKeys, loadGatewayModels, PLATFORM_BASE, presetOf, ready, saveAiSettings, saveBrowserKeys, serverLends, visionOf, type AiSettings } from "../settings";
import { loadServerKeys, type ServerKeys } from "../keyVault";
import { modelChoices, pickModel, platformChoiceId, type KeyInventory } from "../modelChoices";
import { importDocument } from "../../import/bus";
import { ATTACH_ACCEPT, ATTACH_LOCAL_REASON, attachFile, kindOfName, nextAttachmentId, partsOf, photoFile, type ChatAttachment } from "./attachments";
import { AttachmentChips, tokensText } from "./AttachmentChips";
import { admit, duplicateOf, fingerprintOf, limiter, MAX_FILES_PER_MESSAGE, MAX_MESSAGE_TOKENS, planMessage, settled, WARN_TOKENS, type PendingAttachment } from "./attachPlan";
import type { StudioApi } from "../tools";
import { fingerprint, undoFingerprintMatches, type ChangeItem, type ChangeSummary } from "./changes";
import { runCommand } from "../../ui/commands";
import { attachmentsOf, entryId, historyOf, loadConversation, updateConversation, watchConversation, withContext, type ChatEntry } from "./conversation";
import { bindItem, chatKeyOf, chatList, clearLocalOnlyChats, deleteChat, openChat, refreshChats, resumeChat, startNewChat, watchChats, type ChatMeta } from "./chats";
import { endRun, liveRun, noticeIfAway, showingConversation, startRun, stopRun, subscribeRuns, updateRun, type LiveRun } from "./runs";
import { useActiveBranch } from "./previewStore";
import { asAgentHost } from "./host";
import { atMenuKey, deleteMentionBefore, filterMentions, insertMention, mentionQuery, mentionsIn, sentMentions, withoutMention, type AtMenu, type Mention, type SentMention } from "./mentions";
import { documentMentions, isDocRef } from "./docMentions";
import { selectStudioMention, studioMentions, studioRefExists } from "./studioMentions";
import { featureClassName } from "../../ui/icons/featureClass";
import { httpModel, onServerKey, platformModelFor, type ChatModel } from "./llm";
import { limitOf, platformState, refreshPlatform, setTurnstileToken, subscribePlatform } from "../platform";
import { AllowanceMeter, LimitCard, takeKeptDraft } from "./PlatformLimit";
import { aiUsageSession, type AiUsageHandle } from "../../cloud/usage";
import { partStudioWorkspace, runAgent, type AgentOutcome, type ChatTurn, type RunOptions, type Step, type WorkspaceFactory } from "./loop";
import { scriptedModel, type ScriptTurn } from "./scripted";
import { VoiceBar } from "../voice/VoiceBar";
import { partOfRef, type StudioSnapshot } from "../context";
import { RELAY_TOOL, type RelayAnswer } from "../voice/voiceSession";
import { clearMark, getMarks, subscribeMark } from "../voice/mark";
import { AiSetup } from "../AiSetup";
import { AdCard } from "../ads/AdCard";
import { onAdRequest } from "../ads/adRequest";
import { base64Of, blobOf, getAdReference, markAdLive, putAdImage, putAdReference } from "../ads/adStore";
import { sizeOf } from "../ads/adStyles";
import type { ImagePart } from "../ads/nanoBanana";
import { renderProductShot } from "../ads/productShot";
import { failAll, geminiGenerate, makeAdImages, newAdEntry, pickPart, serverGenerate, stylesOf, withTile, type AdEntry, type Generate } from "../ads/runAd";
import { hasServerEleven, hasServerGemini, probeServerGemini, subscribeServerGemini } from "../voice/voiceSettings";
import { displayPartName, partsMap } from "../../partstudio/partProps";
import { maybeAutoNameDocument } from "./autoName";
import { onVoiceWish, requestVoice, requestVoiceStop, subscribeVoiceStatus, voiceIsOn, voiceStatus } from "../voice/launch";
import { usePhoneChat } from "../phoneChat";
import { describeRef } from "../../partstudio/references";
import { clearIfSent, editChatDraft, imeEnter, isWriting, opensChat, phoneDrafts, phoneStatus, restoreIfEmpty, seenIn, watchDraftEdits, type DraftEdit, type ModelState } from "./phoneStatus";
import { loadVoiceSettings, voiceReady } from "../voice/voiceSettings";
import type { VoiceStatus, VoiceTurn } from "../voice/voiceSession";
import "./agent.css";
import "./phone.css";

const MODEL_ERROR: Parameters<typeof friendlyError>[1] = {
  upstream_error: (info) =>
    info.message && /model host|api key|base_url|model|credit|quota|rate/i.test(info.message)
      ? cap(info.message)
      : "The model host rejected the request. Check the API key, model name and base URL.",
  402: (info) =>
    info.message?.trim()
      ? cap(info.message.trim())
      : "The model host requires credits or billing on your API key to answer this request.",
  502: "The model host did not respond. Check the base URL and that the Thrivima server can reach it.",
  429: "Too many requests to the model host. Wait a moment, then retry.",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/[.!?]*$/, (p) => p || ".");

declare global {
  interface Window {
    /** Dev builds only: a scripted model for the next request (e2e and demos). */
    __gcAssistantScript?: ScriptTurn[] | null;
    /** Dev builds only: generated images are the part's own render, without calling Gemini (e2e and demos). */
    __gcAdFake?: boolean;
  }
}

/**
 * The text model's settings as sent: a Gemini model without a key of its own takes the Gemini key from the voice
 * settings (one key for talking, typing and images); with none, the request goes on the server's (llm.ts).
 */
const withGeminiKey = (s: AiSettings): AiSettings => (isGemini(s) && !s.apiKey.trim() ? { ...s, apiKey: loadVoiceSettings().apiKey.trim() } : s);
/** A text model is set up: as the settings say, or a Gemini model the server's key runs (Gemma is not one). */
const textReady = (s: AiSettings): boolean =>
  isPlatform(s) ? (platformState().models ?? []).length > 0 : ready(withGeminiKey(s)) || (serverLends(s) && (hasServerGemini() || (platformState().models ?? []).length > 0));

/** The server has said whether it lends its Gemini key (yes or no); until then a phone treats the model as loading. */
let geminiAnswered = false;
const askGemini = () => probeServerGemini().then(() => void (geminiAnswered = true));
/** Thrivima's model list or the server's Gemini answer is still on its way: "no model" would be a guess. */
const modelLoading = () => platformState().models === null || !geminiAnswered;
/** A phone's Send (and a queued send) waits up to 10 s for the models to load rather than asking to set one up (docs/design/mobile-chat.md §4.2). */
async function modelSettled(s: AiSettings): Promise<boolean> {
  void askGemini();
  for (let t = 0; t < 10_000 && !textReady(s) && modelLoading(); t += 200) await new Promise((r) => setTimeout(r, 200));
  return textReady(s);
}
const STILL_WORKING = "The assistant is still working on the last request.";
/**
 * Chats with a send under way that has not started its run yet (it may wait 10 s for the models). Marked at once, not
 * in React state, so a second tap or Enter before the next render cannot add the message twice; outside the panel,
 * so a chat left and opened again during the wait is covered too.
 */
const sending = new Set<string>();
/** Chats whose send waits for the models: the status line says so, in a panel that remounted meanwhile too. */
const waitingChats = new Set<string>();
const waitingListeners = new Set<() => void>();
function setChatWaiting(key: string, on: boolean): void {
  if (waitingChats.has(key) === on) return;
  if (on) waitingChats.add(key);
  else waitingChats.delete(key);
  for (const l of [...waitingListeners]) l();
}
const subscribeWaiting = (onChange: () => void) => {
  waitingListeners.add(onChange);
  return () => void waitingListeners.delete(onChange);
};
/** What a phone's selection chip names: the item, or how many; "" with nothing picked. */
function pickText(snap: StudioSnapshot): string {
  const n = snap.selection.length;
  return !n ? "" : n === 1 ? describeRef(snap.selection[0], snap.names) : `${n} items`;
}
/**
 * The dock re-renders the panel when the selection's size changes, not when one pick replaces another or a part is
 * renamed: the chip looks again after each tap or key, and twice a second for the rest (the assistant's own picks).
 */
function watchPicks(onChange: () => void): () => void {
  let frame = 0;
  const soon = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(onChange);
  };
  const timer = window.setInterval(onChange, 500);
  addEventListener("pointerup", soon, true);
  addEventListener("keyup", soon, true);
  return () => {
    cancelAnimationFrame(frame);
    window.clearInterval(timer);
    removeEventListener("pointerup", soon, true);
    removeEventListener("keyup", soon, true);
  };
}
const noWatch = () => () => undefined;
/** A send whose run has started: what the run takes from it. */
interface Begun {
  ac: AbortController;
  scripted: ChatModel | null;
  history: ChatTurn[];
  words: string;
  context: ChatEntry["context"] | null;
  mentioned: SentMention[];
  attached: ChatAttachment[];
  chatAttachments: ChatAttachment[];
}
/** Talk's one-time explanation on a phone was accepted in this browser. */
const TALK_OK = "graphicad.phone.talkConfirmed";
const VOICE_WORDS: Partial<Record<VoiceStatus, string>> = { connecting: "Connecting…", listening: "Listening", working: "Working…", speaking: "Speaking…", muted: "Microphone off" };

/** The model picker's last row: opens the settings to add a key or a host. */
const SETUP_MODEL = "__setup";

/** Beside Send: which model the message goes to and whose key pays for it; offers every model that has a key. */
function ModelPicker({ settings, inventory, onPick, disabled }: { settings: AiSettings; inventory: KeyInventory; onPick: (id: string) => void; disabled: boolean }) {
  const choices = modelChoices(settings, inventory);
  const preset = presetOf(settings);
  const currentId = isPlatform(settings) ? platformChoiceId(settings.model.trim()) : preset === "custom" ? "current" : preset;
  let current = choices.find((c) => c.id === currentId) ?? choices.find((c) => c.id === "current");
  // A legacy Gemini setting lent Thrivima's key goes to whichever model the plan offers: name that one.
  if (current?.source === "server" && !isPlatform(settings)) current = choices.find((c) => c.id === platformChoiceId(platformModelFor(settings))) ?? current;
  const options = [...choices.map((c) => ({ value: c.id, label: c.label })), { value: SETUP_MODEL, label: "Set up another model…", icon: Settings2 }];
  return (
    <div className="ai-model-row" title={current ? `Messages go to ${current.model}, ${current.sourceSentence}.` : undefined}>
      <span className="ai-model-row-label" aria-hidden="true">{phrase("Send to")}</span>
      <Select size={24} className="ai-model-pick" value={current?.id} onValueChange={onPick} options={options} aria-label={phrase("Model the message goes to")} disabled={disabled} />
    </div>
  );
}

/** The scripted model the e2e suite hands over, once; never in production builds. */
function takeScript(): ChatModel | null {
  if (!import.meta.env.DEV) return null;
  const script = window.__gcAssistantScript;
  if (!script) return null;
  window.__gcAssistantScript = null;
  scripting = true;
  return scriptedModel(script);
}
/**
 * Once a script has driven a request, the message box stays for the next one: the suite sets each script from
 * outside React, so no render follows it, and a panel that finished its request would otherwise show "Connect a
 * model" until something unrelated re-rendered it.
 */
let scripting = false;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "4 features · 1 part · 2 selected": what goes with every message, in the panel's words. */
function contextLine(features: number, parts: number, selected: number): string {
  if (!features && !parts && !selected) return "Empty Component";
  return [count(features, "feature"), count(parts, "part"), selected ? `${selected} selected` : ""].filter(Boolean).join(" · ");
}

const hasScript = () => import.meta.env.DEV && (scripting || !!window.__gcAssistantScript);

/** R7-G2: uploads at once; the rest wait (the server reads a STEP file with the geometry kernel). */
const uploads = limiter(4);
let chipSeq = 0;

/** R7-G: the server speaks Anthropic's own API to this provider (images and PDFs go natively). */
function nativeFiles(s: AiSettings): boolean {
  if (s.dialect === "anthropic") return true;
  if (s.dialect === "openai") return false;
  try {
    return /(^|\.)anthropic\.com$/i.test(new URL(s.baseUrl.trim()).hostname);
  } catch {
    return false;
  }
}

/**
 * What the panel works with in one tab: the Component's is built from its
 * StudioApi below; another tab (OpenSCAD) hands over its own.
 */
export interface AgentSurface {
  /** Each document tab keeps its own conversation. */
  key: string;
  /** The tab it works on and its document: a request keeps running after the tab is left, marked on the tab, and stops when the document closes (runs.ts). */
  tabId?: string;
  docId?: string;
  /** Active branch on a server document, scoping live runs when switching branches. */
  branch?: string | null;
  /** The tab's name now, for the notice when a request ends while another tab is open. */
  tabName?(): string;
  /** "4 features · 1 part": what goes with every message, in the panel's words. */
  context: string;
  readOnly: string | null;
  /** A note under the toolbar about what the assistant cannot do here, or null. */
  banner: string | null;
  /** The empty chat's invitation, with an example request. */
  emptyHint: string;
  /** The change card's second button: "Show in tree", "Show in code". */
  showLabel: string;
  /** The message box's example while it is empty. */
  placeholder: string;
  run(o: Omit<RunOptions, "host" | "workspace">): Promise<AgentOutcome>;
  undo(): void;
  /** Why these changes cannot be undone from the card now, or null. */
  undoReason(c: ChangeSummary): string | null;
  show?(c: ChangeSummary): void;
  showReason?(c: ChangeSummary): string | null;
  /** The model context for the camera button ("Capture window as context"), or absent where there is none. */
  viewContext?(o?: { perf?: boolean }): ViewContext | null;
  /** What @ offers in the message box (mentions.ts): parts, features, instances, mates, the selection. */
  mentions?(): Mention[];
  /** Whether an @ref still names something here; a deleted one is marked stale (chip and model), not dropped. */
  mentionExists?(ref: string): boolean;
  /** Select a picked @item in the tab through its own selection (tree, view, instance list). */
  selectMention?(m: Mention): void;
  /** The tab's own workspace: Talk (Gemini Live) uses it too. Absent: a Component's, or no voice. */
  workspace?: WorkspaceFactory;
  /** What is selected, as refs, for voice's "this" and "these". */
  selection?(): string[];
  /** Generate image here: the tab's picture of what it shows (an assembly's view). */
  picture?(): Promise<SurfacePicture | null>;
}

/** A picture a tab hands Generate image: what it is, and the reference image Nano Banana keeps the shape of. */
export interface SurfacePicture {
  /** What the pictures are of, for "again" (an assembly tab's id). */
  part: string;
  name: string;
  material?: string;
  size?: readonly [number, number, number];
  reference: ImagePart;
}

/** The time and tab a capture is named after: "View · Component 1 · 14:05.png". */
export function captureName(tab: string, at = new Date()): string {
  const hh = String(at.getHours()).padStart(2, "0"), mm = String(at.getMinutes()).padStart(2, "0");
  return `View · ${tab.replace(/[\\/:*?"<>|]/g, "-")} · ${hh}:${mm}.png`;
}

/** The context chip's words. */
export const contextLabel = (perf: boolean) => (perf ? "Model context + rebuild profile" : "Model context");

function partStudioSurface(api: StudioApi, phone = false): AgentSurface {
  const host = asAgentHost(api);
  const snap = api.snapshot();
  const readOnly = host.readOnlyReason?.() ?? (api.readOnly ? "This document is view only." : null);
  const noKernel = host.kernelReason?.() ?? null;
  return {
    key: conversationKeyOf(api),
    tabId: snap.tabId,
    docId: host.doc?.()?.id,
    branch: host.branch?.() ?? null,
    tabName: () => api.snapshot().tabName,
    context: contextLine(snap.features.length, snap.result?.bodies.length ?? 0, snap.selection.length),
    readOnly,
    banner: noKernel ? "Local document: the assistant can sketch and set variables. Solids need a Thrivima server." : null,
    emptyHint: "Describe a part or a change: \"a 60 × 40 × 10 mm plate with four M5 holes 6 mm from the corners\". It sketches, builds and checks each step, and you can undo it all at once.",
    showLabel: "Show in tree",
    placeholder: noKernel ? "Sketch a 30 mm hexagon on Top, fully defined…" : "Add four M5 holes 6 mm from the corners of the top face…",
    run: (o) => runAgent({ ...o, host }),
    mentions: () => studioMentions(api.snapshot(), host.doc?.()),
    mentionExists: (ref) => studioRefExists(api.snapshot(), host.doc?.(), ref),
    selectMention: (m) => void selectStudioMention(host, m.ref),
    undo: () => host.undo?.(),
    undoReason: (c) => {
      if (!host.undo) return "Undo is not available here.";
      if (readOnly) return readOnly;
      const doc = host.doc?.();
      if (!undoFingerprintMatches(doc, c, () => !doc || fingerprint(doc, api.snapshot().tabId) === c.fingerprint)) return `The model changed since; use ${phone ? "Undo at the top" : "Edit › Undo"} to step back.`;
      return null;
    },
    viewContext: api.viewContext
      ? (o) => {
          const input = api.viewContext?.();
          return input ? buildViewContext(input, { perf: o?.perf, capturedAt: new Date().toISOString() }) : null;
        }
      : undefined,
    // Show in tree opens a phone's tree sheet; if features live in another Component, switch to that tab first.
    show: (c) => {
      const curTab = api.snapshot().tabId;
      if (c.tabId && c.tabId !== curTab) {
        void runCommand(`tab.open.${c.tabId}`);
        return;
      }
      host.revealFeatures?.(c.featureIds, { openTree: true });
    },
    showReason: (c) => {
      if (!c.featureIds.length) return "This change added or edited no features.";
      const curTab = api.snapshot().tabId;
      if (c.tabId && c.tabId !== curTab) {
        const target = host.doc?.()?.tabs[c.tabId];
        if (target?.kind.type === "part_studio" && c.featureIds.some((id) => target.kind.type === "part_studio" && target.kind.features[id])) return null;
        return "Those features are no longer in that Component.";
      }
      if (!host.revealFeatures) return "Not available here.";
      const ps = api.snapshot().ps;
      if (!c.featureIds.some((id) => ps.features[id])) return "Those features are no longer in the tree.";
      return null;
    },
  };
}

/**
 * The Assistant for the open tab. The dock keeps one panel slot for every tab, so without a key
 * React would reuse the same panel when another Component opens: the chat list switched, but the
 * request still running, its live steps, the message being written, attached files and the Talk
 * connection all carried over. Keyed by the tab's conversation, each Component gets its own panel,
 * chat and connection. A request it sent keeps running when the tab is left (runs.ts): its steps
 * show again on return, its reply lands in its own chat, and a notice says when it ends elsewhere.
 */
export default function AgentPanel(props: { api?: StudioApi; surface?: AgentSurface }) {
  const docId = props.surface?.docId ?? (props.api ? asAgentHost(props.api).doc?.()?.id : undefined);
  const item = docId ? `doc:${docId}` : (props.surface?.key ?? conversationKeyOf(props.api!));
  const activeBranch = useActiveBranch(docId);
  const branch = props.surface?.branch ?? (props.api ? asAgentHost(props.api).branch?.() : null) ?? activeBranch;
  // Each item keeps every chat (chats.ts); the panel shows the open one, keyed by it, so
  // opening another chat or starting a new one gives a fresh panel on that conversation.
  bindItem(item, docId);
  const chat = useSyncExternalStore(useCallback((f: () => void) => watchChats(item, f), [item]), () => openChat(item));
  useEffect(() => void refreshChats(item), [item]);
  const chatKey = chatKeyOf(item, chat);
  return <TabAgentPanel key={`${chatKey}@${branch ?? ""}`} chatKey={chatKey} item={item} branch={branch} {...props} />;
}

function conversationKeyOf(api: StudioApi): string {
  return asAgentHost(api).conversationKey?.() ?? `tab:${api.snapshot().tabId}`;
}

function TabAgentPanel({ api, surface: given, chatKey, item, branch }: { api?: StudioApi; surface?: AgentSurface; chatKey: string; item: string; branch: string | null }) {
  // On a phone the shell hosts this panel as the chat bar (ai/phoneChat.ts); null on desktops and tablets.
  const phone = usePhoneChat();
  const surface = given ?? partStudioSurface(api!, !!phone);
  // The open chat's conversation (chats.ts): its entries, its running request (scoped by branch).
  const key = chatKey;
  const runKey = branch ? `${key}@${branch}` : key;
  const [settings, setSettings] = useState<AiSettings>(loadAiSettings);
  // The chat first, always: settings open only from the gear or a "Set up" button, never by themselves.
  const [screen, setScreen] = useState<"chat" | "settings">("chat");
  // Read after an await (a send that waited for the models), when this render's `phone` may be out of date.
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  /** An open asked for while a sketch or a dialog has the bottom of the screen: done when it gives it back (§4.1). */
  const openLater = useRef(false);
  /** Opens the phone's chat; never over a sketch or a dialog, and never from a panel whose element was left. */
  const openSheet = (how: "user" | "auto") => {
    const p = phoneRef.current;
    if (!p || !mounted.current) return;
    if (p.suppressed) openLater.current = true;
    else p.expand(how);
  };
  useEffect(() => {
    if (!phone || phone.suppressed || !openLater.current) return;
    openLater.current = false;
    phone.expand("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone?.suppressed]);
  /**
   * Every way into setup goes through here: on a phone the settings need the open chat, and setting `screen` alone
   * does nothing when it already says "settings" from an earlier visit. "user": a press; "auto": the panel's own doing.
   */
  const openSettings = (how: "user" | "auto") => {
    setScreen("settings");
    openSheet(how);
  };
  // The chat lives in conversation.ts, not here: a request still running after this tab was left writes its reply there.
  const entries = useSyncExternalStore(useCallback((f: () => void) => watchConversation(key, f), [key]), () => loadConversation(key));
  // A guest who signed up from the limit card gets back the message they were writing.
  const [draft, setDraft] = useState(() => takeKeptDraft() || (phone && phoneDrafts.get(chatKey)) || "");
  /** Goes up each time the Talk button on the 3D view asks for voice. */
  const [voiceAuto, setVoiceAuto] = useState(0);
  // Typing to Gemini (no text model set up): each message goes to the voice session, a new id each time.
  const [geminiText, setGeminiText] = useState<{ id: number; text: string } | null>(null);
  const [geminiDraft, setGeminiDraft] = useState("");
  const sendToGemini = () => {
    const text = geminiDraft.trim();
    if (!text) return;
    setGeminiText((t) => ({ id: (t?.id ?? 0) + 1, text }));
    setGeminiDraft("");
  };
  /** Items picked with @ for the message being written; those still named in it go with it. */
  const [picked, setPicked] = useState<Mention[]>([]);
  /** The open @ list: where its @ is, what it offers and which row is active. */
  const [atMenu, setAtMenu] = useState<AtMenu | null>(null);
  /** Where the caret goes once the message box shows a text this code just changed (set in the same commit, so fast typing never lands before it). */
  const caretAfter = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = caretAfter.current;
    const el = inputRef.current;
    if (at == null || !el) return;
    caretAfter.current = null;
    // A phone's keyboard comes up only when the user taps the box.
    if (!phone) el.focus();
    el.setSelectionRange(at, at);
  }, [draft]);
  /** The request in progress: its steps, the words so far, a tool call still arriving, and when it last showed progress. */
  const dock = useDock();
  // The request in progress lives in runs.ts, so leaving the tab does not end it and coming back shows it again.
  const live = useSyncExternalStore(subscribeRuns, () => liveRun(runKey));
  const logRef = useRef<HTMLDivElement>(null);
  // Follow new output only while the reader is at the bottom: scrolling up to read stays put.
  const following = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const busy = live != null;
  const context = surface.context;
  const readOnly = surface.readOnly;
  const configured = textReady(settings);
  // The model picker beside Send: which keys exist, read again each time the chat comes back from settings.
  const [account, setAccount] = useState<ServerKeys | null>(null);
  const [browserKeys, setBrowserKeys] = useState<Record<string, string>>(loadBrowserKeys);
  // Account keys live on a Thrivima server; a local document has none to ask for.
  const onServer = !!importDocument()?.docId;
  useEffect(() => {
    if (screen !== "chat" || !onServer) return;
    let live = true;
    loadServerKeys().then((k) => live && setAccount(k), () => undefined);
    return () => {
      live = false;
    };
  }, [screen, onServer]);
  const serverGemini = useSyncExternalStore(subscribeServerGemini, hasServerGemini, () => false);
  const platform = useSyncExternalStore(subscribePlatform, platformState, platformState);
  // If the user's team disables custom BYOK or hides Thrivima's default models, switch seamlessly to an allowed team/managed model.
  useEffect(() => {
    const models = platform.models;
    const tp = platform.teamPolicy;
    if (!models?.length || !tp) return;
    const def = models.find((m) => m.default) ?? models[0];
    if (!def) return;
    const onPlat = isPlatform(settings);
    const platValid = onPlat && models.some((m) => m.id === settings.model.trim() || m.model === settings.model.trim());
    if ((tp.allow_member_byok === false && !onPlat) || (onPlat && !platValid)) {
      const next: AiSettings = { baseUrl: PLATFORM_BASE, model: def.id, apiKey: "" };
      setSettings(next);
      saveAiSettings(next);
    }
  }, [platform.models, platform.teamPolicy, settings]);
  const tier = platform.allowance?.tier ?? null;
  const prevTier = useRef(tier);
  useEffect(() => {
    if (prevTier.current !== tier) {
      prevTier.current = tier;
      if (tier && tier !== "guest") {
        clearLocalOnlyChats();
        void refreshChats(item);
      }
    }
  }, [tier, item]);
  const inventory: KeyInventory = { account: account?.keys ?? null, policy: account?.policy ?? null, browser: browserKeys, talkKey: !!loadVoiceSettings().apiKey.trim(), serverGemini, models: loadGatewayModels(), platform: platform.models ?? [] };
  const allChoices = modelChoices(settings, inventory);
  const currentChoiceId = (() => {
    const preset = presetOf(settings);
    const id = isPlatform(settings) ? platformChoiceId(settings.model.trim()) : preset === "custom" ? "current" : preset;
    let cur = allChoices.find((c) => c.id === id) ?? allChoices.find((c) => c.id === "current");
    if (cur?.source === "server" && !isPlatform(settings)) cur = allChoices.find((c) => c.id === platformChoiceId(platformModelFor(settings))) ?? cur;
    return cur?.id ?? null;
  })();
  const altModels = allChoices.filter((c) => c.id !== currentChoiceId && c.source !== "missing");
  const applyModelChoice = (id: string): AiSettings | null => {
    if (id === SETUP_MODEL) {
      openSettings("user");
      return null;
    }
    const next = pickModel(settings, id, inventory);
    setSettings(next.settings);
    saveAiSettings(next.settings);
    setBrowserKeys(next.browser);
    saveBrowserKeys(next.browser);
    return next.settings;
  };
  const onPickModel = (id: string) => {
    applyModelChoice(id);
  };
  // R7-G: files attached to the next message. R7-G2: several, each with its own state.
  const [pending, setPendingState] = useState<PendingAttachment[]>([]);
  const pendingRef = useRef(pending);
  const setPending = useCallback((fn: (l: PendingAttachment[]) => PendingAttachment[]) => {
    setPendingState((l) => (pendingRef.current = fn(l)));
  }, []);
  const uploadsRef = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    for (const ac of uploadsRef.current.values()) ac.abort();
    uploadsRef.current.clear();
  }, []);
  const uploading = pending.filter((p) => p.status === "uploading").length;
  const attachDoc = importDocument()?.docId ?? null;
  const attachOff = !attachDoc ? ATTACH_LOCAL_REASON : readOnly ? "Attaching files needs edit access to this document (they are kept in it)." : null;
  const vision = visionOf(settings);
  const native = nativeFiles(settings);
  const plan = useMemo(() => planMessage(pending, attachmentsOf(entries), { native, vision }), [pending, entries, native, vision]);
  const readyChips = pending.filter((p) => p.status === "ready");
  const fileInput = useRef<HTMLInputElement>(null);
  // "Ask AI about this item" and Capture window: the model context going with the next message.
  const [ctxChip, setCtxChip] = useState<{ label: string; text: string; tokens: number } | null>(null);
  // Capture & Annotate modal state and un-burned source blobs per pending image chip so regions can be re-edited cleanly.
  type CaptureMeta = {
    sourceBlob: Blob;
    fileName: string;
    annotations: AnnotationItem[];
    grounder: CaptureAnnotatorProps["grounder"];
  };
  type AnnotateSession = CaptureMeta & {
    replaceKey?: string;
    pendingCtx?: { label: string; text: string; tokens: number } | null;
  };
  const [annotateSession, setAnnotateSession] = useState<AnnotateSession | null>(null);
  const captureMetaRef = useRef(new Map<string, CaptureMeta>());
  /** A preset waiting for its picture to attach before it sends. */
  const [sendWhenReady, setSendWhenReady] = useState(false);
  /** That send waits for the models to load (a plain prompt sent from elsewhere). */
  const askWaits = useRef(false);
  const patch = (key: string, change: Partial<PendingAttachment>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...change } : x)));
  const addFiles = (files: readonly File[]): string[] => {
    if (!files.length) return [];
    if (attachOff || !attachDoc) {
      toast({ tone: "warning", title: "Files can't be attached here", description: attachOff ?? ATTACH_LOCAL_REASON });
      return [];
    }
    // Each file is admitted or refused on its own: the ones that fit attach, the rest say why.
    const decisions = admit(files, pendingRef.current, attachmentsOf(entries).length);
    let used: { id: string }[] = [...attachmentsOf(entries), ...pendingRef.current];
    const added = files.map((f, i): PendingAttachment => {
      const base = { key: `c${++chipSeq}`, document: attachDoc, hash: "", name: f.name, kind: kindOfName(f.name) ?? "text", size: f.size, fingerprint: fingerprintOf(f) } as const;
      const d = decisions[i];
      if (!d.ok) return { ...base, id: "", status: "error", error: d.reason };
      const id = nextAttachmentId(used);
      used = [...used, { id }];
      return { ...base, id, status: "uploading", progress: 0 };
    });
    setPending((l) => [...l, ...added]);
    // A refusal below the fold would go unseen: bring the first one into view.
    const firstRefused = added.find((p) => p.status === "error");
    if (firstRefused) requestAnimationFrame(() => document.querySelector(`.ai-composer [data-chip="${firstRefused.key}"]`)?.scrollIntoView({ block: "nearest" }));
    added.forEach((p, i) => {
      if (p.status !== "uploading") return;
      const ac = new AbortController();
      uploadsRef.current.set(p.key, ac);
      void uploads(() => (ac.signal.aborted ? Promise.reject(new DOMException("removed", "AbortError")) : attachFile(attachDoc, files[i], p.id, (progress) => patch(p.key, { progress }), ac.signal)))
        .then((a) => setPending((l) => {
          // Stored by content hash: the same bytes under another name are not attached twice. Uploads finish
          // in any order; the copy given first is the one kept.
          const at = l.findIndex((x) => x.key === p.key);
          const dup = duplicateOf(a.hash, p.key, l);
          const later = dup && l.indexOf(dup) > at ? dup : null;
          const twice = (x: PendingAttachment, of: PendingAttachment): PendingAttachment => ({ ...x, status: "error", error: `Same file as ${of.id}: not attached twice.` });
          return l.map((x) => {
            if (x.key === p.key) return dup && !later ? twice({ ...x, ...a }, dup) : { ...x, ...a, status: "ready", progress: undefined };
            if (later && x.key === later.key) return twice(x, { ...p, ...a });
            return x;
          });
        }))
        .catch((e: unknown) => {
          if (ac.signal.aborted) return;
          patch(p.key, { status: "error", error: `Could not be read: ${e instanceof Error ? e.message : String(e)}` });
        })
        .finally(() => uploadsRef.current.delete(p.key));
    });
    return added.map((p) => p.key);
  };
  const removeChip = (key: string) => {
    uploadsRef.current.get(key)?.abort();
    const hadAnnot = (captureMetaRef.current.get(key)?.annotations.length ?? 0) > 0;
    captureMetaRef.current.delete(key);
    setPending((l) => l.filter((x) => x.key !== key));
    if (hadAnnot) {
      const stillAny = [...captureMetaRef.current.values()].some((m) => m.annotations.length > 0);
      if (!stillAny) setCtxChip((cur) => mergeAnnotationsIntoContext(cur, null));
    }
  };
  // R7-G2: files dragged over the panel: a drop zone says where they go. The document's import drop zone
  // (ImportHost, around every tab) must not see them too: stopped here, a drop on the chat attaches and never imports.
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const carriesFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");
  const onDragEnter = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current++;
    setDragging(true);
  };
  const onDragOver = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = attachOff || busy ? "none" : "copy";
  };
  const onDragLeave = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  };
  const onDropFiles = (e: DragEvent) => {
    dragDepth.current = 0;
    setDragging(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (busy) {
      toast({ tone: "warning", title: "Files can't be attached now", description: "Wait for the assistant to finish." });
      return;
    }
    setScreen("chat");
    addFiles([...e.dataTransfer.files]);
  };
  const onPasteFiles = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  };

  // Each document tab keeps its own conversation (the panel is keyed by it, so `key` never changes here).
  const setEntries = useCallback((fn: (e: ChatEntry[]) => ChatEntry[]) => updateConversation(key, fn), [key]);
  // Whether this tab's chat is on screen, for the notice a request gives when it ends while another tab is open.
  useEffect(() => showingConversation(runKey), [runKey]);

  useEffect(() => {
    const el = logRef.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [entries, live]);

  /**
   * Capture the active view as a PNG chip (the viewer's own renderer: one
   * frame drawn and read back) and put the model context beside it. Runs only
   * from an explicit action: the camera button, a command, a menu item.
   * When `capture.annotate` is set, opens the interactive region annotator
   * before attaching, preserving live 3D `markPick` grounding.
   */
  const captureNow = async (ask: Pick<AssistantAsk, "capture" | "context" | "contextLabel">): Promise<boolean> => {
    const ctx = ask.context?.() ?? null;
    const nextCtx = ctx ? { label: ask.contextLabel ?? "Model context", text: ctx.text, tokens: ctx.tokens } : null;
    if (!ask.capture?.annotate && nextCtx) setCtxChip(nextCtx);
    if (!ask.capture) return true;
    const view = getActiveViewport();
    if (!view?.captureView) {
      toast({ tone: "warning", title: "Nothing to capture", description: "Open a Component or an Assembly to capture its view." });
      return false;
    }
    try {
      const dom = view.overlay()?.dom;
      const grounder: CaptureAnnotatorProps["grounder"] =
        dom && view.markPick && dom.clientWidth > 0 && dom.clientHeight > 0
          ? { viewportW: dom.clientWidth, viewportH: dom.clientHeight, markPick: (stroke) => view.markPick!(stroke) }
          : null;
      const shot = await view.captureView({ outline: ask.capture.outline });
      const tab = (ctx?.payload.tab as { name?: string } | undefined)?.name ?? "View";
      const fileName = captureName(tab);
      if (ask.capture.annotate) {
        if (attachOff || !attachDoc) {
          toast({ tone: "warning", title: "Files can't be attached here", description: attachOff ?? ATTACH_LOCAL_REASON });
          return false;
        }
        setAnnotateSession({
          sourceBlob: shot.blob,
          fileName,
          annotations: [],
          grounder,
          pendingCtx: nextCtx,
        });
        return true;
      }
      const keys = addFilesRef.current([new File([shot.blob], fileName, { type: "image/png" })]);
      if (keys[0]) {
        captureMetaRef.current.set(keys[0], { sourceBlob: shot.blob, fileName, annotations: [], grounder });
      }
      return true;
    } catch (e) {
      toast({ tone: "warning", title: "The view could not be captured", description: e instanceof Error ? e.message : String(e) });
      return false;
    }
  };
  const openChipAnnotator = useCallback(async (item: PendingAttachment) => {
    const saved = captureMetaRef.current.get(item.key);
    if (saved) {
      setAnnotateSession({
        ...saved,
        replaceKey: item.key,
      });
      return;
    }
    try {
      const blob = await fileBlob(item.document, item.hash);
      setAnnotateSession({
        sourceBlob: blob,
        fileName: item.name,
        annotations: [],
        grounder: null,
        replaceKey: item.key,
      });
    } catch (e) {
      toast({ tone: "warning", title: "Could not open image for annotation", description: e instanceof Error ? e.message : String(e) });
    }
  }, []);
  const applyAnnotation = useCallback((res: CaptureAnnotatorResult) => {
    const session = annotateSession;
    setAnnotateSession(null);
    if (!session) return;
    if (session.replaceKey) {
      uploadsRef.current.get(session.replaceKey)?.abort();
      captureMetaRef.current.delete(session.replaceKey);
      const next = pendingRef.current.filter((x) => x.key !== session.replaceKey);
      pendingRef.current = next;
      setPendingState(next);
    }
    const keys = addFilesRef.current([new File([res.blob], res.fileName, { type: "image/png" })]);
    if (keys[0]) {
      captureMetaRef.current.set(keys[0], {
        sourceBlob: session.sourceBlob,
        fileName: session.fileName,
        annotations: res.annotations,
        grounder: session.grounder,
      });
    }
    const annotBlock = formatAnnotationsContext(res.annotations, res.fileName, { width: res.width, height: res.height });
    setCtxChip((cur) => mergeAnnotationsIntoContext(session.pendingCtx ?? cur, annotBlock));
    if (!phoneRef.current) requestAnimationFrame(() => inputRef.current?.focus());
  }, [annotateSession, setPending]);
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  const captureRef = useRef(captureNow);
  captureRef.current = captureNow;

  useEffect(() => onAssistantAsk((ask) => {
    setScreen("chat");
    if (ask.prompt) setDraft((d) => (d.trim() ? `${d.trim()}\n${ask.prompt}` : ask.prompt));
    if (ask.mentions?.length) setPicked((l) => [...l.filter((m) => !ask.mentions!.some((n) => n.ref === m.ref)), ...ask.mentions!]);
    if (!phone) requestAnimationFrame(() => inputRef.current?.focus());
    if (ask.capture || ask.context) {
      void captureRef.current(ask).then((ok) => {
        if (ok && ask.send) setSendWhenReady(true);
      });
    } else if (ask.send) {
      // A prompt from elsewhere (a new document made from the dashboard): sent once a model is ready.
      askWaits.current = true;
      setSendWhenReady(true);
    }
  }, { docId: surface.docId, tabId: surface.tabId }), [surface.docId, surface.tabId]);

  // A preset sends once its picture is attached (or could not be: then with the context alone).
  useEffect(() => {
    if (!sendWhenReady || busy || pending.some((p) => p.status === "uploading") || !draft.trim()) return;
    setSendWhenReady(false);
    void send(draft, askWaits.current);
    askWaits.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendWhenReady, pending, busy, draft, ctxChip]);


  // What goes with a message, as the latest render has it: a send that waited for the models reads it after the wait.
  const latest = useRef({ pending, plan, picked, ctxChip });
  latest.current = { pending, plan, picked, ctxChip };

  /**
   * One request to the typed Assistant; what it answered, for Talk to say when Talk relayed it. `wait`: the models
   * may still be loading (a phone's Send, a queued prompt), so give them up to 10 s before asking to set one up.
   */
  const send = async (text: string, wait = false, overrideSettings?: AiSettings): Promise<RelayAnswer> => {
    const activeSettings = overrideSettings ?? settings;
    following.current = true; // a new message is read from its start
    const prompt = text.trim();
    if (!prompt) return { ok: false, reply: "", error: "There was nothing to ask." };
    if (liveRun(runKey) || sending.has(runKey)) return { ok: false, reply: "", error: STILL_WORKING };
    sending.add(runKey);
    let begun: RelayAnswer | Begun;
    try {
      begun = await begin(prompt, wait, activeSettings);
    } finally {
      sending.delete(runKey);
    }
    if (!("ac" in begun)) return begun;
    const { ac, scripted, history, words, context, mentioned, attached, chatAttachments } = begun;
    const setLive = (fn: (l: LiveRun) => LiveRun) => updateRun(runKey, ac, fn);
    let steps: Step[] = [];
    // Made once the run exists, inside its try: a meter for a send that never ran would never be ended.
    let meter: AiUsageHandle | null = null;
    try {
      const chosen = withGeminiKey(activeSettings);
      // Each request's token counts, cached input included, go to cloud usage reporting if enabled.
      const m = (meter = scripted ? null : aiUsageSession({ feature: "assistant", keySource: onServerKey(chosen) ? "server" : "own", model: activeSettings.model }));
      const base = scripted ?? httpModel(chosen);
      const model: ChatModel = m ? (req) => base({ ...req, onUsage: (u) => (req.onUsage?.(u), m.addChat(u)) }) : base;
      const out = await surface.run({
        model,
        history,
        // The model reads the words, then the model context block (the chip the user saw).
        prompt: withContext({ content: words, context: context ?? undefined, mentions: mentioned }),
        attachments: partsOf(attached),
        chatAttachments,
        signal: ac.signal,
        events: {
          onStep: (s) => {
            steps = steps.some((x) => x.id === s.id) ? steps.map((x) => (x.id === s.id ? s : x)) : [...steps, s];
            setLive((l) => ({ ...l, steps, since: Date.now(), wroteAt: undefined }));
          },
          onText: (t) => setLive((l) => ({ ...l, text: t, since: Date.now(), wroteAt: Date.now() })),
          onDraft: (d) => setLive((l) => ({ ...l, draft: d, since: d ? l.since : Date.now(), wroteAt: undefined })),
        },
      });
      if (out.limit) {
        // Partial work was committed before hitting the 402 limit: show ChangeCard and LimitCard together.
        const retry = out.changes ? continueText(prompt) : prompt;
        setEntries((e) => [...e, {
          id: entryId(),
          role: "assistant",
          content: out.reply,
          steps: out.steps,
          changes: out.changes,
          rolledBack: out.rolledBack,
          limit: out.limit,
          retryPrompt: retry,
          ...(out.fea ? { fea: out.fea } : {}),
        }]);
        editDraft(restoreIfEmpty(prompt));
        void refreshPlatform();
        noticeIfAway(runKey, { tone: "warning", title: "stopped", text: out.limit.message });
        return { ok: false, reply: out.reply, error: out.limit.message };
      }
      const retryableNoChange = Boolean(out.noChangeHint || (out.rolledBack && !out.stopped));
      setEntries((e) => [...e, {
        id: entryId(),
        role: "assistant",
        content: out.reply,
        steps: out.steps,
        changes: out.changes,
        rolledBack: out.rolledBack,
        noChangeHint: out.noChangeHint,
        retryPrompt: retryableNoChange ? prompt : undefined,
        confirm: out.needsConfirmation,
        // The step budget ran out but the work was kept: offer to carry on from here.
        continuePrompt: out.stoppedByLimit ? continueText(prompt) : undefined,
        ...(out.fea ? { fea: out.fea } : {}),
      }]);
      if (out.changes && !out.rolledBack) {
        const snap = api?.snapshot();
        const partNames = snap
          ? (snap.result?.bodies ?? []).map((b) => displayPartName(b.name, partsMap(snap.ps)[b.id]))
          : [];
        maybeAutoNameDocument(surface.docId, { prompt, partNames });
      }
      noticeIfAway(runKey, out.rolledBack || out.stoppedByLimit ? { tone: "warning", title: "stopped", text: out.rolledBack || out.reply } : { title: "finished", text: out.reply || out.changes?.title });
      if (out.rolledBack) return { ok: false, reply: out.reply, error: out.rolledBack };
      return { ok: true, reply: out.reply || (out.changes ? "Done." : "") };
    } catch (e) {
      const limit = limitOf(e);
      if (limit) {
        // Nothing was lost: the message goes back in the box for after the reset, a sign-up or a key.
        setEntries((list) => [...list, { id: entryId(), role: "assistant", content: "", steps, limit, retryPrompt: prompt }]);
        editDraft(restoreIfEmpty(prompt));
        void refreshPlatform();
        noticeIfAway(runKey, { tone: "warning", title: "stopped", text: limit.message });
        return { ok: false, reply: "", error: limit.message };
      }
      const error = friendlyError(e, MODEL_ERROR);
      setEntries((list) => [...list, { id: entryId(), role: "assistant", content: "", steps, error, retryPrompt: prompt, rolledBack: steps.some((s) => s.mutates && s.status === "ok") ? "Nothing was changed." : undefined }]);
      noticeIfAway(runKey, { tone: "danger", title: "could not finish", text: error });
      return { ok: false, reply: "", error };
    } finally {
      meter?.end();
      endRun(runKey, ac);
      // A phone keeps its keyboard down: the canvas shows the result.
      if (!phone) requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  /** A send up to its run starting: the user's entry in the chat and the run, or why it stopped before that. */
  const begin = async (prompt: string, wait: boolean, activeSettings: AiSettings = settings): Promise<RelayAnswer | Begun> => {
    const scripted = takeScript();
    if (!scripted && !textReady(activeSettings) && !(wait && (await settle(activeSettings)))) {
      // A panel left during the wait has no voice session to take them: the words stay, as below.
      if (wait && talkReady && mounted.current) {
        // Talk is set up and no text model is: Gemini takes typed words too, as the desktop's "Message Gemini" box.
        clearSent(prompt);
        setGeminiText((t) => ({ id: (t?.id ?? 0) + 1, text: prompt }));
        return { ok: true, reply: "" };
      }
      // Nothing is lost: the words stay in the box while the user sets a model up.
      if (phone) editDraft(restoreIfEmpty(prompt));
      openSettings("auto");
      return { ok: false, reply: "", error: "No typing model is set up: choose one in the Assistant's settings." };
    }
    // A run may have started while this one waited for the models.
    if (liveRun(runKey)) return { ok: false, reply: "", error: STILL_WORKING };
    const { pending, plan, picked, ctxChip } = latest.current;
    const entries = loadConversation(key);
    const history = historyOf(entries);
    // Names still in the text go with it; one whose item was deleted since goes marked stale, so the model asks.
    const mentioned = sentMentions(prompt, picked, (ref) => isDocRef(ref) || (surface.mentionExists?.(ref) ?? true));
    if (wait) clearSent(prompt);
    else setDraft("");
    setPicked([]);
    setAtMenu(null);
    // Sent: every read file that fits. Refused and failed chips go; files over the budget stay for the next message.
    const sentPending = pending.filter((p) => p.status === "ready" && plan.chips.get(p.key)?.sent);
    const attached = sentPending.map(settled);
    for (const p of sentPending) captureMetaRef.current.delete(p.key);
    setPending((l) => l.filter((p) => p.status === "ready" && !attached.some((a) => a.id === p.id)));
    // Talk hands over the marks drawn with the words: the model reads them, the chat shows a chip, not the JSON.
    const marked = /\n*<marks>([\s\S]*?)<\/marks>\s*$/.exec(prompt);
    const words = marked ? prompt.slice(0, marked.index).trim() : prompt;
    const markChip = marked ? { label: "Marks on the model", text: `<marks>${marked[1]}</marks>`, tokens: Math.ceil(marked[0].length / 4) } : null;
    const context = ctxChip && markChip ? { ...ctxChip, text: `${ctxChip.text}\n\n${markChip.text}`, tokens: ctxChip.tokens + markChip.tokens } : (ctxChip ?? markChip);
    setCtxChip(null);
    const user: ChatEntry = { id: entryId(), role: "user", content: words, ...(attached.length ? { attachments: attached } : {}), ...(context ? { context } : {}), ...(mentioned.length ? { mentions: mentioned } : {}) };
    setEntries((e) => [...e, user]);
    const chatAttachments = [...attachmentsOf(entries), ...attached];
    const ac = startRun(runKey, { tabId: surface.tabId, tabName: surface.tabName?.(), docId: surface.docId, branch });
    if (!ac) return { ok: false, reply: "", error: STILL_WORKING };
    return { ac, scripted, history, words, context, mentioned, attached, chatAttachments };
  };
  /**
   * A send's change to the box. On a phone it also reaches the kept draft and the panel showing this chat by then
   * (editChatDraft): one left and opened again while the send waited took the old words from the kept draft. The
   * phone as it is now: the send may have waited.
   */
  const editDraft = (edit: DraftEdit) => {
    setDraft(edit);
    if (phoneRef.current) editChatDraft(key, edit);
  };
  /** Empties the box of the words just sent, and only those: a send that waited must not wipe what was typed meanwhile. */
  const clearSent = (prompt: string) => editDraft(clearIfSent(prompt));

  const stop = () => stopRun(runKey);
  const settle = async (s: AiSettings) => {
    setChatWaiting(runKey, true);
    try {
      return await modelSettled(s);
    } finally {
      setChatWaiting(runKey, false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (phone) phoneSend(draft);
    else void send(draft);
  };
  // ------------------------------------------------------------- @ mentions
  /** Opens, filters or closes the @ list for the text and caret as they are now. */
  const updateAt = (text: string, caret: number) => {
    const q = surface.mentions ? mentionQuery(text, caret) : null;
    if (!q) {
      if (docSearchTimer.current != null) {
        window.clearTimeout(docSearchTimer.current);
        docSearchTimer.current = null;
      }
      docSearch.current?.abort();
      setAtMenu(null);
      return;
    }
    const items = filterMentions(surface.mentions!(), q.query);
    setAtMenu((m) => ({ start: q.start, caret, items, active: m && m.start === q.start ? Math.min(m.active, Math.max(0, items.length - 1)) : 0 }));
    // The user's other documents that match, asked a moment after typing stops; appended under this document's items.
    if (docSearchTimer.current != null) {
      window.clearTimeout(docSearchTimer.current);
      docSearchTimer.current = null;
    }
    docSearch.current?.abort();
    if (q.query.trim().length < 2) return;
    const ac = new AbortController();
    docSearch.current = ac;
    docSearchTimer.current = window.setTimeout(() => {
      docSearchTimer.current = null;
      if (ac.signal.aborted) return;
      void documentMentions(q.query, surface.docId, ac.signal).then(
        (docs) => {
          if (ac.signal.aborted || !docs.length) return;
          setAtMenu((m) => (m && m.start === q.start ? { ...m, items: [...m.items.filter((x) => !isDocRef(x.ref)), ...docs].slice(0, 24) } : m));
        },
        () => undefined,
      );
    }, 250);
  };
  const docSearch = useRef<AbortController | null>(null);
  const docSearchTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (docSearchTimer.current != null) window.clearTimeout(docSearchTimer.current);
    docSearch.current?.abort();
  }, []);
  const chooseMention = (m: Mention) => {
    if (!atMenu) return;
    const { text, caret } = insertMention(draft, atMenu.start, atMenu.caret, m.label);
    caretAfter.current = caret;
    setDraft(text);
    setPicked((l) => [...l.filter((x) => x.ref !== m.ref), m]);
    setAtMenu(null);
    // The app shows what the @name points at: the same selection a click in the tree or the view makes.
    if (!isDocRef(m.ref)) surface.selectMention?.(m);
  };
  /** The @ button: an @ at the caret, which opens the list. */
  const startMention = () => {
    const el = inputRef.current;
    const at = el?.selectionStart ?? draft.length;
    const lead = at > 0 && !/\s/.test(draft[at - 1]) ? " " : "";
    const text = `${draft.slice(0, at)}${lead}@${draft.slice(at)}`;
    const caret = at + lead.length + 1;
    caretAfter.current = caret;
    setDraft(text);
    updateAt(text, caret);
  };
  /** The row under the pointer becomes the active one (Enter picks it); nothing opens. */
  const highlightMention = (i: number) => setAtMenu((m) => (m ? { ...m, active: i } : m));
  const inDraft = mentionsIn(draft, picked);
  // Another document's items are checked by the tools that read them, not against this document.
  const isStale = (ref: string) => !isDocRef(ref) && !(surface.mentionExists?.(ref) ?? true);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (atMenu) {
      const r = atMenuKey(atMenu, e);
      if (r.handled) {
        e.preventDefault();
        if (e.key === "Escape") e.stopPropagation();
        if (r.accept) chooseMention(r.accept);
        else setAtMenu(r.menu);
        return;
      }
    }
    // Backspace at the end of an @name takes the whole name, as deleting a chip does.
    if (e.key === "Backspace" && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const t = e.currentTarget;
      const cut = t.selectionStart === t.selectionEnd ? deleteMentionBefore(draft, t.selectionStart ?? 0, inDraft) : null;
      if (cut) {
        e.preventDefault();
        caretAfter.current = cut.caret;
        setDraft(cut.text);
        setAtMenu(null);
        return;
      }
    }
    // Enter sends (Shift+Enter adds a new line), IME's Enter picks its word, and Ctrl/Cmd+Enter still sends.
    const ime = imeEnter({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode });
    const hasAtChoice = !!atMenu && atMenu.items.length > 0;
    if (e.key === "Enter" && !ime && ((e.metaKey || e.ctrlKey) || (!e.shiftKey && !e.altKey && !hasAtChoice))) {
      e.preventDefault();
      if (!busy && uploading === 0 && !waiting) {
        if (phone) phoneSend(draft);
        else void send(draft);
      }
    } else if (e.key === "Escape" && busy) {
      e.preventDefault();
      e.stopPropagation();
      stop();
    }
  };

  const undo = (entry: ChatEntry) => {
    const c = entry.changes;
    if (!c) return;
    surface.undo();
    setEntries((list) => list.map((x) => (x.id === entry.id ? { ...x, undone: true } : x)));
    toast({ title: "Undone", description: c.title.replace(/^Assistant: /, "") });
  };

  const undoState = (entry: ChatEntry): string | null => {
    const c = entry.changes;
    if (!c) return "Nothing to undo.";
    if (entry.undone) return "Already undone.";
    return surface.undoReason(c);
  };

  const showReason = (c: ChangeSummary | null | undefined): string | null => (c ? (surface.showReason?.(c) ?? null) : "Nothing changed.");

  const lastConfirm = !busy && entries.at(-1)?.role === "assistant" && entries.at(-1)?.confirm;
  const last = entries.at(-1);
  /** Answers the assistant's last question where it was asked: Gemini's in its session, the text model's by send. */
  const answer = (text: string) => {
    if (last && geminiEntries.current.has(last.id)) setGeminiText((t) => ({ id: (t?.id ?? 0) + 1, text }));
    else void send(text);
  };

  // Voice (Gemini Live / ElevenLabs): every workspace with a voice factory; each spoken request lands in this chat like a typed one.
  const voiceWorkspace: WorkspaceFactory | null = given ? (given.workspace ?? null) : api ? (o) => partStudioWorkspace(asAgentHost(api), o) : null;
  // Which of the two ways to ask is set up: talking (Gemini) and typing (a text model).
  const canTalk = !!voiceWorkspace;
  // The server's Gemini or ElevenLabs key counts once it has said so: re-render when either changes.
  useSyncExternalStore(subscribeServerGemini, hasServerGemini, () => false);
  useSyncExternalStore(subscribeServerGemini, hasServerEleven, () => false);
  const talkReady = canTalk && voiceReady(loadVoiceSettings());
  const typing = configured || hasScript();
  useEffect(() => onVoiceWish((w) => {
    if (w !== "start") return;
    setScreen("chat");
    setVoiceAuto((n) => n + 1);
  }), []);
  // Generate image (ai/ads): four product pictures of a part, or one the user described, made with Nano Banana from a render of it.
  const adRuns = useRef(new Map<string, { ctl: AbortController; entryId: string }>());
  useEffect(() => () => {
    const cancelled = new Set<string>();
    for (const r of adRuns.current.values()) {
      r.ctl.abort();
      cancelled.add(r.entryId);
    }
    adRuns.current.clear();
    if (cancelled.size) {
      updateConversation(key, (list) =>
        list.map((e) => (cancelled.has(e.id) && e.ad ? { ...e, ad: failAll(e.ad, "Cancelled.") } : e)),
      );
    }
  }, [key]);
  const updateAd = (id: string, f: (ad: AdEntry) => AdEntry) => setEntries((list) => list.map((e) => (e.id === id && e.ad ? { ...e, ad: f(e.ad) } : e)));
  const adFake = () => import.meta.env.DEV && !!window.__gcAdFake;
  const adGenerate = (): Generate => {
    if (adFake()) return (_prompt, reference) => new Promise((done) => setTimeout(() => done(reference), 300));
    const s = loadVoiceSettings();
    // No key in this browser: the server's (a guest, or anyone it lends Gemini to).
    if (!s.apiKey.trim() && hasServerGemini()) return serverGenerate;
    return geminiGenerate(s.apiKey, s.imageModel);
  };
  const runAdTiles = async (id: string, product: AdEntry["product"], prompt: string | undefined, reference: ImagePart, only?: number[]) => {
    const adRunKey = only ? `${id}:${only.join(",")}` : `${id}:all`;
    adRuns.current.get(adRunKey)?.ctl.abort();
    const ctl = new AbortController();
    adRuns.current.set(adRunKey, { ctl, entryId: id });
    await makeAdImages({
      product,
      reference,
      only,
      styles: stylesOf(prompt),
      generate: adGenerate(),
      signal: ctl.signal,
      onImage: (i, image) => {
        putAdImage(id, i, blobOf(image));
        updateAd(id, (a) => withTile(a, i, { status: "done", error: undefined }));
      },
      onError: (i, message) => updateAd(id, (a) => withTile(a, i, { status: "error", error: message })),
      onLimit: (limit) => {
        setEntries((list) => list.map((e) => (e.id === id ? { ...e, limit } : e)));
        void refreshPlatform();
      },
    });
    if (adRuns.current.get(adRunKey)?.ctl === ctl) adRuns.current.delete(adRunKey);
  };
  /** Generate image from a tab that pictures itself (an assembly): its view is the reference. */
  const startSurfaceAd = async (want: { prompt?: string; from?: "menu" | "assistant" }) => {
    const pic = await surface.picture!().catch((e: unknown) => {
      toast({ title: "Nothing to picture", description: e instanceof Error ? e.message : String(e), tone: "warning" });
      return null;
    });
    if (!pic) return;
    const prompt = want.prompt?.trim() || undefined;
    const ad = newAdEntry(pic.part, { name: pic.name, material: pic.material, size: pic.size }, prompt);
    const id = entryId();
    markAdLive(id);
    putAdReference(id, pic.reference);
    const ask: ChatEntry[] = want.from === "assistant" ? [] : [{ id: entryId(), role: "user", content: prompt ? `Picture of ${pic.name}: ${prompt}` : `Images of ${pic.name}` }];
    setEntries((list) => [...list, ...ask, { id, role: "assistant", content: "", ad }]);
    await runAdTiles(id, ad.product, prompt, pic.reference);
  };
  const startAd = async (want: { part?: string; prompt?: string; from?: "menu" | "assistant" }) => {
    if (!api && !surface.picture) return;
    // The server's answer may not be in yet (Generate image right after the page opened): wait for it before asking for a key.
    if (!loadVoiceSettings().apiKey.trim() && !hasServerGemini() && !adFake()) await probeServerGemini();
    if (!loadVoiceSettings().apiKey.trim() && !hasServerGemini() && !adFake()) {
      // Asked for by the assistant mid-chat, the chat opens by itself; from a menu, by the person's press.
      openSettings(want.from === "assistant" ? "auto" : "user");
      toast({ title: "Add your Gemini key", description: "Generated images use the same Gemini key as voice." });
      return;
    }
    setScreen("chat");
    if (!api) return startSurfaceAd(want);
    if (want.from === "assistant") await api.waitIdle().catch(() => undefined);
    const snap = api.snapshot();
    const parts = snap.ps ? partsMap(snap.ps) : {};
    const body = pickPart(snap.result?.bodies ?? [], snap.selection, want.part, (b) => displayPartName(b.name, parts[b.id]));
    if (!body?.positions?.length) {
      toast({ title: "Nothing to picture", description: want.part ? `There is no part ${JSON.stringify(want.part)} with a shape.` : "Model a part first.", tone: "warning" });
      return;
    }
    const part = body.id;
    const props = parts[part];
    const name = displayPartName(body.name, props);
    const prompt = want.prompt?.trim() || undefined;
    const ad = newAdEntry(part, { name, material: props?.material, size: sizeOf(body.positions) }, prompt);
    const id = entryId();
    markAdLive(id);
    // Asked for in the chat (Gemini, the text model): the request is already there in the user's words.
    const ask: ChatEntry[] = want.from === "assistant" ? [] : [{ id: entryId(), role: "user", content: prompt ? `Picture of ${name}: ${prompt}` : `Images of ${name}` }];
    setEntries((list) => [...list, ...ask, { id, role: "assistant", content: "", ad }]);
    let reference: ImagePart;
    try {
      // The part alone, from the side the user is looking at it.
      const tint = props?.color ?? (body.color ? ([body.color[0], body.color[1], body.color[2]] as const) : null);
      const blob = await renderProductShot(body, { material: props?.material ?? null, tint }, getActiveViewport()?.cameraPose?.() ?? null);
      reference = { mimeType: "image/png", data: await base64Of(blob) };
      putAdReference(id, reference);
    } catch (e) {
      updateAd(id, (a) => failAll(a, `The part could not be pictured: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    await runAdTiles(id, ad.product, prompt, reference);
  };
  const startAdRef = useRef(startAd);
  startAdRef.current = startAd;
  useEffect(() => onAdRequest((r) => void startAdRef.current(r)), []);
  const retryAdTile = (m: ChatEntry, i: number) => {
    const reference = getAdReference(m.id);
    if (!m.ad) return;
    if (!reference) return void startAd({ part: m.ad.part, prompt: m.ad.prompt });
    updateAd(m.id, (a) => withTile(a, i, { status: "working", error: undefined }));
    void runAdTiles(m.id, m.ad.product, m.ad.prompt, reference, [i]);
  };

  // Replies from Gemini (voice or typed to it): its questions are answered in the same conversation.
  const geminiEntries = useRef(new Set<string>());
  // Marks drawn on the model belong to the session too: New chat clears them, so it is on while there are any.
  const markCount = useSyncExternalStore(subscribeMark, getMarks).length;

  // Talk relaying to this Assistant ("Gemini voice + your model") reaches the latest send: its model, its busy state.
  const sendRef = useRef(send);
  sendRef.current = send;
  const relay = useCallback((request: string) => sendRef.current(request), []);

  const onVoiceTurn = (t: VoiceTurn) => {
    // A relayed request already has its entries: the user's words and the Assistant's reply, with its steps and undo.
    if (t.steps.some((s) => s.tool === RELAY_TOOL)) return;
    const replyId = entryId();
    geminiEntries.current.add(replyId);
    // Talk says its replies aloud: they never open a phone's chat over the model by themselves.
    if (phone) seenIn(key, entries).opened = replyId;
    setEntries((list) => [
      ...list,
      ...(t.user ? [{ id: entryId(), role: "user" as const, content: t.user }] : []),
      {
        id: replyId,
        role: "assistant" as const,
        content: t.reply || (t.changes ? "Done." : ""),
        steps: t.steps,
        changes: t.changes,
        ...(t.rolledBack ? { rolledBack: t.rolledBack } : {}),
        ...(t.confirm ? { confirm: true } : {}),
      },
    ]);
    if (t.changes && !t.rolledBack) {
      const snap = api?.snapshot();
      const partNames = snap
        ? (snap.result?.bodies ?? []).map((b) => displayPartName(b.name, partsMap(snap.ps)[b.id]))
        : [];
      maybeAutoNameDocument(surface.docId, { prompt: t.user ?? "", partNames });
    }
  };

  // ------------------------------------------------------------- phone (docs/design/mobile-chat.md §4.2, §4.3)
  const expanded = !!phone?.expanded;
  const vstatus = useSyncExternalStore(subscribeVoiceStatus, voiceStatus, voiceStatus);
  const voiceOn = voiceIsOn(vstatus);
  const [probed, setProbed] = useState(geminiAnswered);
  useEffect(() => {
    if (phone && !probed) void askGemini().then(() => setProbed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Typed words go to Gemini when Talk is set up and no text model is, as the desktop's "Message Gemini" box does.
  const modelState: ModelState = typing || talkReady ? "ready" : platform.models === null || !probed ? "loading" : "none";
  /** Send is waiting for the models to load. */
  const waiting = useSyncExternalStore(subscribeWaiting, () => waitingChats.has(runKey));
  // The reply already there when this chat first opened is not news, and one closed stays closed (seenIn).
  const [dismissed, setDismissedState] = useState(() => (phone ? seenIn(key, entries).dismissed : entries.at(-1)?.id));
  const setDismissed = (id: string) => {
    seenIn(key, entries).dismissed = id;
    setDismissedState(id);
  };
  const snap = phone && api ? api.snapshot() : null;
  const pickLabel = useSyncExternalStore(phone && api && !phone.suppressed ? watchPicks : noWatch, () => (phone && api ? pickText(api.snapshot()) : ""));
  const status = phone ? phoneStatus({ entries, live, waiting, dismissed, model: modelState, emptyModel: !!snap && !snap.features.length, readOnly: !!readOnly, noKernel: !!surface.banner }) : null;
  const statusRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const openRef = useRef(expanded);
  openRef.current = expanded;
  const photoInput = useRef<HTMLInputElement>(null);
  const [talkAsk, setTalkAsk] = useState(false);
  // One short line: the box is one row at rest on a phone or tablet.
  const phonePlaceholder = modelState === "none" ? "Ask Thrivima…" : pickLabel ? "What should change here?" : snap && !snap.features.length ? "Ask or describe a part…" : "Ask or describe a change…";
  useEffect(() => {
    if (phone) phoneDrafts.set(key, draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  // A send started from an earlier panel of this chat (its element left and opened again meanwhile) edits this box.
  // A layout effect, so it is listening before the [draft] effect above saves this render's box; an edit that landed
  // between this panel's first render and now is taken from the kept draft it already applied to.
  const onPhone = !!phone;
  useLayoutEffect(() => {
    if (!onPhone) return undefined;
    const stop = watchDraftEdits(key, setDraft);
    const kept = phoneDrafts.get(key);
    if (kept !== undefined) setDraft((d) => (d === kept ? d : kept));
    return stop;
  }, [key, onPhone]);
  // A request that ended with a question, a limit, a failure or a long answer opens the chat to read it (§4.2): when
  // it ends, or when the person comes back to this chat if it ended while another element was open. Once per reply,
  // and only once a sketch or a dialog has given the bottom of the screen back.
  const lastId = entries.at(-1)?.id;
  useEffect(() => {
    if (!phone || busy || phone.suppressed) return;
    const seen = seenIn(key, entries);
    const e = entries.at(-1);
    if (!e || !opensChat(e, seen)) return;
    seen.opened = e.id;
    phone.expand("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, lastId, phone?.suppressed]);
  // Opened: the latest reply from its start.
  useEffect(() => {
    if (!expanded) return;
    // Opened by the panel itself (setup, a question) while focus waited on the status line, which the open chat empties.
    if (document.activeElement === statusRef.current) headRef.current?.focus();
    requestAnimationFrame(() => logRef.current?.lastElementChild?.scrollIntoView({ block: "start" }));
  }, [expanded]);
  /** Sent from the bar: the keyboard drops and the chat folds away, so the canvas shows the work. */
  const phoneSend = (text: string) => {
    if (!text.trim() || busy || waiting || uploading > 0 || sending.has(runKey)) return;
    inputRef.current?.blur();
    phone?.collapse();
    void send(text, true);
    // Or, when the send opened the chat at once (no model: setup), its heading: the panel opened it, so the host leaves focus be.
    requestAnimationFrame(() => (openRef.current ? headRef.current : statusRef.current)?.focus());
  };
  const startTalk = () => {
    setTalkAsk(false);
    try {
      localStorage.setItem(TALK_OK, "1");
    } catch {
      /* not kept: asked again next time */
    }
    setVoiceAuto((n) => n + 1);
  };
  // Talk listens and answers aloud: the first tap in a browser says so before the microphone opens.
  const onTalk = () => {
    let ok = false;
    try {
      ok = localStorage.getItem(TALK_OK) === "1";
    } catch {
      /* ask */
    }
    if (ok) setVoiceAuto((n) => n + 1);
    else setTalkAsk(true);
  };
  const captureView = () => void captureNow({ capture: { outline: true }, context: () => surface.viewContext?.() ?? null, contextLabel: contextLabel(false) });
  const captureAndAnnotateView = () => void captureNow({ capture: { outline: true, annotate: true }, context: () => surface.viewContext?.() ?? null, contextLabel: contextLabel(false) });
  const annotatorModal = annotateSession && (
    <Suspense fallback={null}>
      <CaptureAnnotator
        sourceBlob={annotateSession.sourceBlob}
        fileName={annotateSession.fileName}
        initialAnnotations={annotateSession.annotations}
        grounder={annotateSession.grounder}
        editing={!!annotateSession.replaceKey}
        onCancel={() => setAnnotateSession(null)}
        onApply={applyAnnotation}
      />
    </Suspense>
  );

  // The pieces of the panel, laid out below as the dock's column (desktop, tablet) or as the phone's chat bar.
  const dropzone = dragging && (
    <div className={`ai-dropzone${attachOff || busy ? " is-off" : ""}`} aria-hidden="true">
      <Upload size={24} {...ICON_STROKE} />
      <strong>{attachOff ? "Files can't be attached here" : busy ? "Wait for the assistant to finish" : "Drop files to attach them"}</strong>
      <span>{attachOff ?? (busy ? "Files can be attached when the reply is done." : `Images, PDF, STEP, IGES, STL, spreadsheets and text; up to ${MAX_FILES_PER_MESSAGE} per message.`)}</span>
    </div>
  );
  const toolbarButtons = (
    <>
      {!phone && canTalk && (
        <IconButton
          label={voiceOn ? "End voice" : "Talk"}
          icon={voiceOn ? PhoneOff : Mic}
          size={24}
          pressed={voiceOn}
          disabled={!voiceOn && busy}
          disabledReason="Wait for the assistant to finish."
          onClick={() => (voiceOn ? requestVoiceStop() : requestVoice())}
        />
      )}
      <IconButton label="Settings" icon={Settings2} size={24} pressed={screen === "settings"} onClick={() => setScreen((s) => (s === "settings" ? "chat" : "settings"))} />
      <ChatHistory item={item} current={key} busy={busy} />
      <IconButton
        label="New chat"
        icon={SquarePen}
        size={24}
        disabled={busy || (entries.length === 0 && markCount === 0)}
        disabledReason={busy ? "Stop the assistant first." : "This chat is already new."}
        // A new chat is a new session (this one stays in History): the marks drawn for the old one go with it.
        onClick={() => {
          clearMark();
          if (entries.length) startNewChat(item);
        }}
      />
    </>
  );
  const banner = readOnly ? (
    <p className="ai-banner" role="note"><Info size={14} {...ICON_STROKE} aria-hidden="true" />{phrase("View only: the assistant can answer questions about this model but cannot change it.")}</p>
  ) : surface.banner ? (
    <p className="ai-banner" role="note"><Info size={14} {...ICON_STROKE} aria-hidden="true" />{surface.banner}</p>
  ) : null;
  const voiceBar = voiceWorkspace && (
    <VoiceBar
      // Keyed by tab so switching tabs cleanly resets tab-specific voice sessions & 3D marks while keeping the document-wide chat open.
      key={surface.tabId ?? surface.key}
      scope={surface.tabId ?? surface.key}
      relay={relay}
      partOf={(ref) => (api ? partOfRef(api.snapshot(), ref) : null)}
      workspace={voiceWorkspace}
      blockedReason={busy ? "Wait for the typed request to finish." : null}
      selection={() => surface.selection?.() ?? api?.snapshot().selection ?? []}
      marks={!given}
      planeFrame={(face) => api?.snapshot().result?.planes?.[face]}
      select={(refs) => api && asAgentHost(api).selectRefs?.(refs)}
      onTurn={onVoiceTurn}
      onSetup={() => openSettings("user")}
      autoStart={voiceAuto}
      typed={geminiText}
    />
  );
  const settingsScreen = (
    <div className="ai-settings-screen" hidden={phone ? !expanded : undefined}>
      <AiSetup
        settings={settings}
        onSettings={(next) => { setSettings(next); saveAiSettings(next); }}
        canTalk={canTalk}
        serverGemini={serverGemini}
        typingReady={configured}
        onDone={() => setScreen("chat")}
      />
    </div>
  );
  // On a phone the models may still be loading: that is not "no model" (docs/design/mobile-chat.md §4.2).
  const typingShown = typing || (!!phone && modelState === "loading");
  const log = (
    <div
      ref={logRef}
      className="ai-log"
      aria-live="polite"
      aria-busy={busy}
      hidden={phone ? !expanded || screen === "settings" : undefined}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {entries.length === 0 && !busy && (
        <EmptyState
          size="sm"
          icon={talkReady ? Mic : Sparkles}
          title={talkReady ? "Talk or type to build" : typingShown ? "Ask the assistant" : "Connect a model to start"}
          description={talkReady
            ? "Say or type what you want, like \"a 60 by 40 millimetre plate, 10 thick\". Draw on the model to show where."
            : typingShown
              ? surface.emptyHint
              : canTalk
                ? "One free Google Gemini key lets you talk, type and make pictures. Claude, OpenAI and others work for typing too."
                : "A free Google Gemini key is the quickest start. Claude, OpenAI, DeepSeek, OpenRouter, Ollama and other models work too."}
          primary={talkReady || typingShown ? undefined : { label: "Set up", onClick: () => openSettings("user") }}
        />
      )}
      {entries.map((m) => (
        <Entry
          key={m.id}
          entry={m}
          native={native}
          vision={vision}
          busy={busy}
          undoReason={undoState(m)}
          showReason={showReason(m.changes)}
          showLabel={surface.showLabel}
          onUndo={() => undo(m)}
          onShow={surface.show ? () => m.changes && surface.show!(m.changes) : undefined}
          onRetry={() => {
            if (m.ad && !m.retryPrompt) {
              const ref = getAdReference(m.id);
              const failed = m.ad.tiles.map((t, i) => (t.status === "error" ? i : -1)).filter((i) => i >= 0);
              setEntries((list) => list.map((x) => (x.id === m.id ? { ...x, limit: undefined, ad: x.ad ? { ...x.ad, tiles: x.ad.tiles.map((t) => (t.status === "error" ? { ...t, status: "working", error: undefined } : t)) } : x.ad } : x)));
              if (ref && failed.length) void runAdTiles(m.id, m.ad.product, m.ad.prompt, ref, failed);
              else void startAd({ part: m.ad.part, prompt: m.ad.prompt });
            } else if (m.retryPrompt) {
              void send(m.retryPrompt);
            }
          }}
          altModels={altModels}
          onRetryWithModel={(choiceId) => {
            if (!m.retryPrompt) return;
            const next = applyModelChoice(choiceId);
            if (next) void send(m.retryPrompt, false, next);
          }}
          onOwnKey={() => openSettings("user")}
          onVerified={(token) => {
            setTurnstileToken(token);
            if (m.ad && !m.retryPrompt) {
              const ref = getAdReference(m.id);
              const failed = m.ad.tiles.map((t, i) => (t.status === "error" ? i : -1)).filter((i) => i >= 0);
              setEntries((list) => list.map((x) => (x.id === m.id ? { ...x, limit: undefined, ad: x.ad ? { ...x.ad, tiles: x.ad.tiles.map((t) => (t.status === "error" ? { ...t, status: "working", error: undefined } : t)) } : x.ad } : x)));
              if (ref && failed.length) void runAdTiles(m.id, m.ad.product, m.ad.prompt, ref, failed);
              else void startAd({ part: m.ad.part, prompt: m.ad.prompt });
            } else if (m.retryPrompt) {
              setDraft("");
              void send(m.retryPrompt);
            }
          }}
          onContinue={() => m.continuePrompt && void send(m.continuePrompt)}
          onAdChoose={(i) => updateAd(m.id, (a) => ({ ...a, chosen: i }))}
          onAdRetry={(i) => retryAdTile(m, i)}
          onAdAgain={() => m.ad && void startAd({ part: m.ad.part, prompt: m.ad.prompt })}
          onAdDescribe={(prompt) => m.ad && void startAd({ part: m.ad.part, prompt })}
          onOpenFea3d={() => {
            if (m.fea && !getStoredFea(m.fea.docId, m.fea.tabId)?.field) {
              requestFeaAutoLoad(m.fea.docId, m.fea.tabId);
            }
            setAnalysisState({ mode: "stress", on: true });
            dock.open("analysis");
          }}
          onFocusFeaSpot={(at) => {
            getActiveViewport()?.focusTarget?.({ sphere: { center: at, radius: 18 }, padding: 1.5 });
          }}
        />
      ))}
      {live && (
        <div className="ai-msg ai-msg--assistant ai-live">
          <StepList steps={live.steps} live />
          {live.text && <Markdown text={live.text} />}
          {/* Always: the model says a sentence, then thinks or writes its next call for minutes with nothing else to show. */}
          <LiveStatus live={live} />
        </div>
      )}
    </div>
  );
  const quick = lastConfirm && (
    <div className="ai-quick" role="group" aria-label={phrase("Answer the assistant")}>
      <Button size="sm" variant="danger" onClick={() => answer("Yes, go ahead.")}>{phrase("Go ahead")}</Button>
      <Button size="sm" variant="secondary" onClick={() => answer("No, keep it.")}>{phrase("Keep it")}</Button>
    </div>
  );
  const attachInfo = (
    <>
      <AttachmentChips
        items={pending}
        native={native}
        vision={vision}
        plan={plan.chips}
        onRemove={removeChip}
        onPages={(id, pages) => setPending((l) => l.map((a) => (a.id === id ? { ...a, pages } : a)))}
        onAnnotate={busy ? undefined : (item) => void openChipAnnotator(item)}
      />
      {ctxChip && <ContextChip chip={ctxChip} onRemove={() => setCtxChip(null)} />}
      {(pending.length > 0 || ctxChip) && (
        <p className="ai-attach-total" role="status" aria-live="polite">
          <span>{plan.sent} file{plan.sent === 1 ? "" : "s"}{ctxChip ? " + model context" : ""} · ≈{tokensText(plan.tokens + (ctxChip?.tokens ?? 0))} tokens{native ? "" : " as text"}</span>
          {uploading > 0 && <span className="ai-attach-busy"><Spinner size={12} label="Attaching" /> {phrase("attaching")} {uploading}</span>}
          {pending.some((p) => p.status === "error") && <span className="ai-attach-bad">{pending.filter((p) => p.status === "error").length} not attached</span>}
          {readyChips.length > plan.sent && <span className="ai-attach-bad">{readyChips.length - plan.sent} over the {MAX_MESSAGE_TOKENS / 1000}k budget</span>}
        </p>
      )}
      {plan.tokens > WARN_TOKENS && (
        <p className="ai-note ai-note--warn" role="note"><CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" /><span>{phrase("These files cost about")} {Math.round(plan.tokens / 1000)}k tokens, sent again with every later message of this chat. Send fewer pages (open a PDF's chip) or fewer files; older turns are dropped first when the chat gets too long.</span></p>
      )}
    </>
  );
  const fileInputEl = <input ref={fileInput} type="file" multiple hidden accept={ATTACH_ACCEPT} onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />;
  const placeholder = readOnly ? "Ask about this model…" : phone ? phonePlaceholder : surface.placeholder;
  const textarea = (
    <Textarea
      onPaste={onPasteFiles}
      aria-label={phrase("Message the assistant")}
      aria-keyshortcuts="Enter"
      placeholder={placeholder}
      value={draft}
      rows={phone ? 1 : 2}
      autoGrow
      maxRows={phone ? 4 : 8}
      enterKeyHint={phone ? "send" : undefined}
      // Rows past the first grow up over the canvas: the host counts them as covered.
      className={phone && !expanded ? "ai-phone-overlay" : undefined}
      ref={inputRef}
      onChange={(e) => {
        if (sendWhenReady) setSendWhenReady(false);
        setDraft(e.target.value);
        updateAt(e.target.value, e.target.selectionStart ?? e.target.value.length);
      }}
      onSelect={(e) => {
        const t = e.currentTarget;
        if (atMenu) updateAt(t.value, t.selectionStart ?? t.value.length);
      }}
      onBlur={() => setTimeout(() => setAtMenu(null), 150)}
      onKeyDown={onKeyDown}
      aria-autocomplete={surface.mentions ? "list" : undefined}
      aria-controls={atMenu ? "ai-at-list" : undefined}
      aria-expanded={surface.mentions ? !!atMenu && atMenu.items.length > 0 : undefined}
      aria-activedescendant={atMenu && atMenu.items.length ? `ai-at-${atMenu.active}` : undefined}
    />
  );
  const atList = atMenu && (
    <div className={`ai-at${phone && !expanded ? " ai-phone-overlay" : ""}`} role="presentation">
      {atMenu.items.length ? (
        <ul id="ai-at-list" role="listbox" aria-label={phrase("Refer to")} className="ai-at-list">
          {atMenu.items.map((m, i) => {
            const Icon = m.icon;
            const head = i === 0 || atMenu.items[i - 1].group !== m.group;
            return (
              <li
                key={m.ref}
                id={`ai-at-${i}`}
                role="option"
                aria-selected={i === atMenu.active}
                className={`ai-at-item${i === atMenu.active ? " is-active" : ""}${head ? " is-first" : ""}${m.fc ? ` ${featureClassName(m.fc)}` : ""}`}
                data-group={head ? m.group : undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  chooseMention(m);
                }}
                onMouseEnter={() => highlightMention(i)}
              >
                {Icon ? <Icon className="fc-glyph" size={14} aria-hidden="true" /> : <AtSign size={14} {...ICON_STROKE} aria-hidden="true" />}
                <span className="ai-at-label">{m.label}</span>
                {m.detail && <span className="ai-at-detail num">{m.detail}</span>}
                <span className={`ai-at-kind${m.fc ? " fc-label" : ""}`}>{m.kind}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ai-at-empty" role="status">
          {phrase("Nothing here is called that.")}{" "}
          {surface.key.startsWith("asm:")
            ? "Instances and mates"
            : surface.key.startsWith("drw:")
              ? "Sheets and views"
              : surface.key.startsWith("cam:")
                ? "Setups and operations"
                : surface.key.startsWith("bom:")
                  ? "BOM items"
                  : "Parts, features, faces of a selected feature, planes, variables and other Components"}{" "}
          can be named with @.
        </p>
      )}
    </div>
  );
  const atChips = inDraft.length > 0 && (
    <p className="ai-at-chips" aria-label={phrase("Referred to")}>
      {inDraft.map((m) => {
        const gone = isStale(m.ref);
        return (
          <span key={m.ref} className={`ai-at-chip${gone ? " is-stale" : ""}`} title={gone ? `${m.ref}: no longer in the model. It is sent marked as gone, and the assistant will ask.` : m.ref}>
            {gone && <CircleAlert size={12} {...ICON_STROKE} aria-hidden="true" />}
            @{m.label} <span className="ai-at-kind">{gone ? "deleted" : m.kind}</span>
            <IconButton size={24} icon={X} label={`Remove @${m.label}${gone ? " (deleted)" : ""}`} onClick={() => setDraft((d) => withoutMention(d, m))} />
          </span>
        );
      })}
    </p>
  );
  const modelPicker = <ModelPicker settings={settings} inventory={inventory} onPick={onPickModel} disabled={busy} />;
  const allowanceMeter = onServerKey(settings) && <AllowanceMeter />;
  const sendDisabled = { disabled: !draft.trim() || uploading > 0 || waiting, disabledReason: waiting ? "Connecting to the model…" : uploading > 0 ? `Wait for ${uploading} file${uploading === 1 ? "" : "s"} to attach.` : "Write a message first." };

  /**
   * The phone's chat (docs/design/mobile-chat.md §4.2): one composer row at the bottom, the status line and the rest
   * floating above it over the canvas, and, expanded, the toolbar and the log as a sheet. The host (shell/phone)
   * places and sizes it; every piece stays mounted in every state, so Talk, the draft and the log survive.
   */
  if (phone) {
    const p = phone;
    const last = entries.at(-1);
    const why = (reason: string) => toast({ tone: "warning", title: "Not available now", description: reason });
    const attachWhy = attachOff ?? (busy ? "Wait for the assistant to finish." : null);
    const captureWhy = busy ? "Wait for the assistant to finish." : !surface.viewContext ? "Nothing to capture here." : null;
    const attachMenu = (
      <Menu
        side="top"
        align="end"
        label="Attach"
        trigger={<IconButton label="Attach" icon={Plus} />}
        // Off items still open: a tap on a phone shows no tooltip, so the reason comes as a notice.
        items={[
          { label: "Take photo", icon: Camera, onSelect: () => (attachWhy ? why(attachWhy) : photoInput.current?.click()) },
          { label: "Photo or file", icon: Paperclip, onSelect: () => (attachWhy ? why(attachWhy) : fileInput.current?.click()) },
          { label: "Capture view", icon: ScanEye, onSelect: () => (captureWhy ? why(captureWhy) : captureView()) },
          { label: "Capture & annotate", icon: Pencil, onSelect: () => (captureWhy ? why(captureWhy) : attachWhy ? why(attachWhy) : captureAndAnnotateView()) },
          ...(surface.mentions ? [{ label: "Refer to a feature (@)", icon: AtSign, onSelect: () => (busy ? why("Wait for the assistant to finish.") : startMention()) }] : []),
        ]}
      />
    );
    const show = () => openSheet("user");
    const text = (t: string) => <span className="ai-phone-text" onClick={show}>{t}</span>;
    const line = expanded || !status ? null : status.kind === "working" ? (
      <>
        <Spinner size={12} label="" />
        <span className="ui-sr-only">{phrase("The assistant is working")}</span>
        <span className="ai-phone-text" aria-hidden="true" onClick={show}>{status.title}…</span>
        {live && <Secs since={live.since} />}
      </>
    ) : status.kind === "done" ? (
      <>
        {status.undone ? <Undo2 size={14} {...ICON_STROKE} aria-hidden="true" /> : <Check size={14} {...ICON_STROKE} aria-hidden="true" className="ai-step-ok" />}
        {text(status.text)}
        {status.undo && last && undoState(last) === null && <Button size="sm" variant="secondary" icon={Undo2} onClick={() => undo(last)}>{phrase("Undo")}</Button>}
        <IconButton icon={X} label="Dismiss" onClick={() => setDismissed(status.id)} />
      </>
    ) : status.kind === "answer" ? (
      <>
        {text(status.text)}
        {status.confirm ? (
          <span className="ai-quick" role="group" aria-label={phrase("Answer the assistant")}>
            <Button size="sm" variant="danger" onClick={() => answer("Yes, go ahead.")}>{phrase("Go ahead")}</Button>
            <Button size="sm" variant="secondary" onClick={() => answer("No, keep it.")}>{phrase("Keep it")}</Button>
          </span>
        ) : (
          <Button size="sm" variant="secondary" icon={ArrowRight} onClick={() => last?.continuePrompt && void send(last.continuePrompt)}>{phrase("Continue")}</Button>
        )}
      </>
    ) : status.kind === "error" ? (
      <>
        <CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" className="ai-step-error" />
        {text(status.text)}
        {status.retry && <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => last?.retryPrompt && void send(last.retryPrompt)}>{phrase("Retry")}</Button>}
        <Button size="sm" variant="ghost" onClick={show}>{phrase("Open")}</Button>
      </>
    ) : status.setup || status.note ? (
      <>
        <Sparkles size={14} {...ICON_STROKE} aria-hidden="true" className="ai-phone-spark" />
        {status.setup && <span className="ai-phone-text" onClick={() => openSettings("user")}>{phrase("Connect a model to start")}</span>}
        {status.setup && <Button size="sm" variant="primary" onClick={() => openSettings("user")}>{phrase("Set up")}</Button>}
        {!status.setup && status.note && <span className="ai-phone-text">{status.note}</span>}
      </>
    ) : null;
    const idleChips = !expanded && status?.kind === "idle" && status.chips.length > 0 ? status : null;
    const action = busy ? (
      <IconButton className="ai-phone-action is-stop" label="Stop" icon={Square} variant="subtle" onClick={stop} aria-keyshortcuts="Escape" />
    ) : !draft.trim() && talkReady && !voiceOn ? (
      <Button className="ai-phone-talk" variant="primary" icon={AudioLines} onClick={onTalk}>{phrase("Talk")}</Button>
    ) : (
      <IconButton className="ai-phone-action is-send" type="submit" label="Send" icon={ArrowUp} variant="primary" {...sendDisabled} />
    );
    return (
      <div className={`ai-panel ai-agent is-phone${expanded ? " is-open" : ""}${p.suppressed ? " is-suppressed" : ""}${dragging ? " is-dropping" : ""}`} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDropFiles}>
        {dropzone}
        <div className="ai-toolbar" hidden={!expanded}>
          <Sparkles size={16} {...ICON_STROKE} className="ai-phone-head-icon" aria-hidden="true" />
          <h2 ref={headRef} className="ai-phone-head" data-phone-chat-heading tabIndex={-1}>{phrase("Assistant")}</h2>
          <p className="ai-context" title={context}>{context}</p>
          {toolbarButtons}
        </div>
        <div className="ai-phone-model" hidden={!expanded || screen === "settings"}>
          {modelPicker}
          {allowanceMeter}
        </div>
        {expanded && banner}
        {screen === "settings" && settingsScreen}
        {log}
        {expanded && quick}
        <div className="ai-composer ai-phone-dock">
          <div className="ai-phone-stack">
            <div className={`ai-phone-talkbar${voiceOn || vstatus === "error" ? " is-on ai-phone-overlay" : ""}`}>{voiceBar}</div>
            {attachInfo}
            {atChips}
            {!expanded && pickLabel && (
              <p className="ai-phone-sel ai-phone-overlay">
                <span>{pickLabel} · will be sent</span>
                <IconButton size={24} icon={X} label="Clear the selection" onClick={() => api && asAgentHost(api).selectRefs?.([])} />
              </p>
            )}
            {talkAsk && (
              <p className="ai-phone-line ai-phone-overlay" role="group" aria-label={phrase("Start Talk")}>
                <span className="ai-phone-text">{phrase("Talk starts a voice conversation: it listens and answers aloud.")}</span>
                <Button size="sm" variant="primary" onClick={startTalk}>{phrase("Start")}</Button>
                <Button size="sm" variant="ghost" onClick={() => setTalkAsk(false)}>{phrase("Cancel")}</Button>
              </p>
            )}
            <div ref={statusRef} className={`ai-phone-status ai-phone-line${line ? " ai-phone-overlay" : ""}${status?.kind === "working" ? " is-working" : ""}`} role="status" tabIndex={-1}>{line}</div>
            {idleChips && (
              <div className="ai-phone-chips-row ai-phone-overlay" role="group" aria-label={phrase("Suggested prompts")}>
                {idleChips.chips.map((c) => (
                  <button key={c.label} type="button" className="ai-phone-chip" title={c.prompt} onClick={() => (idleChips.send ? phoneSend(c.prompt) : setDraft(c.prompt))}>
                    <Sparkles size={13} {...ICON_STROKE} aria-hidden="true" />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>
            )}
            {atList}
          </div>
          <form className="ai-phone-row" onSubmit={onSubmit}>
            {p.lead}
            <div className="ai-phone-pill">
              {attachMenu}
              <div className="ai-phone-box">
                {textarea}
                <span className="ai-phone-ph" aria-hidden="true">{placeholder}</span>
              </div>
              {action}
            </div>
            <IconButton
              className="ai-phone-toggle"
              data-phone-chat-toggle=""
              data-has-msgs={entries.length > 0 || busy ? "" : undefined}
              label={expanded ? "Hide chat" : "Show chat"}
              icon={expanded ? ChevronDown : ChevronUp}
              aria-expanded={expanded}
              onClick={() => {
                if (expanded) return p.collapse();
                openSheet("user");
                requestAnimationFrame(() => headRef.current?.focus());
              }}
            />
            {fileInputEl}
            <input ref={photoInput} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { addFiles([...(e.target.files ?? [])].map((f) => photoFile(f))); e.target.value = ""; }} />
          </form>
        </div>
        {p.suppressed && voiceOn && createPortal(
          <div className="ai-phone-voice" role="group" aria-label={phrase("Voice")}>
            <span role="status">{VOICE_WORDS[vstatus]}</span>
            <Button size="sm" variant="danger" icon={PhoneOff} onClick={requestVoiceStop}>{phrase("End voice")}</Button>
          </div>,
          document.body,
        )}
        {annotatorModal}
      </div>
    );
  }

  return (
    <div className={`ai-panel ai-agent${dragging ? " is-dropping" : ""}`} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDropFiles}>
      {dropzone}
      <div className="ai-toolbar">
        <p className="ai-context" title={context}>{context}</p>
        {toolbarButtons}
      </div>
      {banner}
      {voiceBar}
      {screen === "settings" ? (
        settingsScreen
      ) : (
        <>
          {log}
          {quick}
          {canTalk && !typing ? (
            talkReady ? (
              // The same Gemini conversation as voice: type, talk, or both, in any order.
              <form className="ai-composer ai-composer--gemini" onSubmit={(e) => { e.preventDefault(); sendToGemini(); }}>
                <Textarea
                  aria-label={phrase("Message Gemini")}
                  aria-keyshortcuts="Enter"
                  placeholder={phrase("Type to Gemini, or talk…")}
                  value={geminiDraft}
                  rows={1}
                  autoGrow
                  maxRows={6}
                  onChange={(e) => setGeminiDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      sendToGemini();
                    }
                  }}
                />
                <div className="ai-composer-actions">
                  <span className="ai-composer-hint">{phrase("Enter to send · Shift+Enter for a new line")}</span>
                  <Button type="submit" variant="primary" size="sm" icon={Send} disabled={!geminiDraft.trim()} disabledReason="Write a message first.">{phrase("Send")}</Button>
                </div>
              </form>
            ) : entries.length > 0 ? (
              <p className="ai-typing-off">
                {phrase("Connect a model to keep going.")}
                <Button variant="ghost" size="sm" onClick={() => openSettings("user")}>{phrase("Set up")}</Button>
              </p>
            ) : null
          ) : (
          <form className="ai-composer" onSubmit={onSubmit}>
            {attachInfo}
            {fileInputEl}
            {textarea}
            {atList}
            {atChips}
            {modelPicker}
            {allowanceMeter}
            <div className="ai-composer-actions">
              {surface.mentions && (
                <IconButton
                  label="Refer to a part or feature (@)"
                  description="Type @ in the message, or press this, to name a part, a feature, a face, a plane, a variable or what is selected. The item is selected in the model too, and the assistant acts on exactly that."
                  icon={AtSign}
                  size={24}
                  onClick={startMention}
                  disabled={busy}
                  disabledReason="Wait for the assistant to finish."
                />
              )}
              <IconButton label={`Attach files: images, PDF, STEP, IGES, STL, spreadsheets, text (up to ${MAX_FILES_PER_MESSAGE})`} icon={Paperclip} size={24} onClick={() => fileInput.current?.click()} disabled={!!attachOff || busy} disabledReason={attachOff ?? "Wait for the assistant to finish."} />
              <IconButton
                label="Capture window as context"
                description="Attach a picture of the view, with the selection outlined, and the model context: picked items, features, variables, units and camera. Only when you press it."
                icon={Camera}
                size={24}
                onClick={captureView}
                disabled={busy || !surface.viewContext}
                disabledReason={busy ? "Wait for the assistant to finish." : "Nothing to capture here."}
              />
              <IconButton
                label="Capture & annotate region"
                description="Capture the view and draw boxes, loops, circles, arrows or pins over specific regions (with optional notes and 3D face/edge matching) before attaching as context."
                icon={Pencil}
                size={24}
                onClick={captureAndAnnotateView}
                disabled={!!attachOff || busy || !surface.viewContext}
                disabledReason={attachOff ?? (busy ? "Wait for the assistant to finish." : "Nothing to capture here.")}
              />
              <span
                className="ai-composer-hint"
                title={busy ? "Esc stops; nothing is kept." : surface.mentions ? "@ to refer · Enter to send · Shift+Enter for a new line" : "Enter to send · Shift+Enter for a new line"}
              >
                {busy ? "Esc stops; nothing is kept." : surface.mentions ? "@ to refer · Enter to send · Shift+Enter for new line" : "Enter to send · Shift+Enter for new line"}
              </span>
              {busy ? (
                <Button type="button" variant="secondary" size="sm" icon={Square} onClick={stop} aria-keyshortcuts="Escape">{phrase("Stop")}</Button>
              ) : (
                <Button type="submit" variant="primary" size="sm" icon={Sparkles} {...sendDisabled}>
                  {phrase("Send")}
                </Button>
              )}
            </div>
          </form>
          )}
        </>
      )}
      {annotatorModal}
    </div>
  );
}

// ------------------------------------------------------------------ entries

/**
 * The prompt Continue re-sends when the step budget runs out. The work already exists in the
 * document, so the model must read the tree before adding anything, or it will duplicate it.
 */
const continueText = (prompt: string) =>
  `Continue the request below from where it stopped: the steps already taken are saved in the document. Read the feature tree and the current state first, do not repeat what exists, and finish the remaining part.\n\n${prompt}`;

function Entry({ entry: m, busy, undoReason, showReason, showLabel, altModels, onUndo, onShow, onRetry, onRetryWithModel, onOwnKey, onVerified, onContinue, onAdChoose, onAdRetry, onAdAgain, onAdDescribe, onOpenFea3d, onFocusFeaSpot, native, vision }: {
  entry: ChatEntry;
  native: boolean;
  vision: boolean;
  busy: boolean;
  undoReason: string | null;
  showReason: string | null;
  showLabel: string;
  altModels: readonly { id: string; label: string; name: string }[];
  onUndo(): void;
  onShow?(): void;
  onRetry(): void;
  onRetryWithModel(choiceId: string): void;
  onOwnKey(): void;
  onVerified(token: string): void;
  onContinue(): void;
  onAdChoose(i: number | null): void;
  onAdRetry(i: number): void;
  onAdAgain(): void;
  onAdDescribe(prompt: string): void;
  onOpenFea3d(): void;
  onFocusFeaSpot(at: [number, number, number]): void;
}) {
  if (m.role === "user") {
    return (
      <ContextMenu label="Message actions" items={[{ id: "copy", label: "Copy message", icon: Copy, onSelect: () => void copyText(m.content) }]}>
        <div className="ai-msg ai-msg--user">
          <Markdown text={m.content} />
          {!!m.attachments?.length && <AttachmentChips items={m.attachments} native={native} vision={vision} />}
          {m.context && <ContextChip chip={m.context} />}
        </div>
      </ContextMenu>
    );
  }
  const items: MenuItem[] = [
    { id: "copy", label: "Copy reply", icon: Copy, onSelect: () => void copyText(m.content || m.error || ""), ...off(m.content || m.error ? null : "The reply is empty.") },
  ];
  if (m.changes) {
    items.push(
      { id: "undo", label: "Undo these changes", icon: Undo2, onSelect: onUndo, ...off(undoReason) },
      ...(onShow ? [{ id: "show", label: showLabel, icon: ListTree, onSelect: onShow, ...off(showReason) }] : []),
    );
  }
  if (m.error || (m.retryPrompt && (m.noChangeHint || m.rolledBack))) {
    items.push({ id: "retry", label: "Retry", icon: RotateCcw, onSelect: onRetry, disabled: busy, disabledReason: "The assistant is busy." });
  }
  if (m.continuePrompt && !m.error) items.push({ id: "continue", label: "Continue where it stopped", icon: ArrowRight, onSelect: onContinue, disabled: busy, disabledReason: "The assistant is busy." });
  const retryActions = m.retryPrompt ? (
    <div className="ai-note-actions">
      <Button size="sm" variant="secondary" icon={RotateCcw} onClick={onRetry} disabled={busy} disabledReason="The assistant is busy.">
        {phrase("Retry")}
      </Button>
      {altModels.length === 1 ? (
        <Button size="sm" variant="secondary" icon={Sparkles} onClick={() => onRetryWithModel(altModels[0].id)} disabled={busy} disabledReason="The assistant is busy.">
          {`Retry with ${altModels[0].name}`}
        </Button>
      ) : altModels.length > 1 ? (
        <Menu
          align="start"
          side="top"
          label="Retry with another model"
          items={[
            ...altModels.map((c) => ({ label: c.label, onSelect: () => onRetryWithModel(c.id) })),
            { kind: "separator" as const },
            { label: "Set up another model…", icon: Settings2, onSelect: onOwnKey },
          ]}
          trigger={
            <Button size="sm" variant="secondary" icon={Sparkles} disabled={busy} disabledReason="The assistant is busy.">
              {phrase("Try another model")}
            </Button>
          }
        />
      ) : (
        <Button size="sm" variant="ghost" icon={Settings2} onClick={onOwnKey} disabled={busy} disabledReason="The assistant is busy.">
          {phrase("Switch model")}
        </Button>
      )}
    </div>
  ) : null;
  const showRolledBackText = Boolean(m.rolledBack && m.rolledBack.trim() !== m.content.trim());
  const showNoChangeCard = !m.error && !m.limit && Boolean(m.noChangeHint || m.rolledBack);
  return (
    <ContextMenu label="Reply actions" items={items}>
      <div className="ai-msg ai-msg--assistant">
        {!!m.steps?.length && <StepList steps={m.steps} />}
        {m.ad && <AdCard id={m.id} ad={m.ad} onChoose={onAdChoose} onRetry={onAdRetry} onAgain={onAdAgain} onDescribe={onAdDescribe} />}
        {m.fea && <FeaCard fea={m.fea} onOpen3d={onOpenFea3d} onFocusSpot={onFocusFeaSpot} />}
        {m.content && <Markdown text={m.content} />}
        {m.changes && <ChangeCard changes={m.changes} undone={!!m.undone} undoReason={undoReason} showReason={showReason} showLabel={showLabel} onUndo={onUndo} onShow={onShow} />}
        {showNoChangeCard && (
          <div className="ai-note ai-note--warn" role="status">
            <CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" />
            <span>
              {showRolledBackText ? m.rolledBack : null}
              {showRolledBackText && m.noChangeHint ? " " : null}
              {m.noChangeHint ?? (!showRolledBackText ? m.rolledBack : null)}
            </span>
            {retryActions}
          </div>
        )}
        {m.continuePrompt && !m.error && (
          <div className="ai-note" role="status">
            <Info size={14} {...ICON_STROKE} aria-hidden="true" />
            <span>{phrase("The steps taken so far are kept.")}</span>
            <Button size="sm" variant="secondary" icon={ArrowRight} onClick={onContinue} disabled={busy} disabledReason="The assistant is busy.">{phrase("Continue")}</Button>
          </div>
        )}
        {m.limit && <LimitCard limit={m.limit} draft={m.retryPrompt ?? ""} onOwnKey={onOwnKey} onRetry={onRetry} onVerified={onVerified} busy={busy} />}
        {m.error && (
          <div className="ai-note ai-note--danger" role="alert">
            <CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" />
            <span>{m.error}{m.rolledBack ? ` ${m.rolledBack}` : ""}</span>
            {retryActions ?? (
              <Button size="sm" variant="secondary" icon={RotateCcw} onClick={onRetry} disabled={busy} disabledReason="The assistant is busy.">{phrase("Retry")}</Button>
            )}
          </div>
        )}
      </div>
    </ContextMenu>
  );
}

/** Disabled props with their reason, or none (the kit requires a reason with every disabled control). */
const off = (reason: string | null): { disabled: true; disabledReason: string } | Record<string, never> => (reason ? { disabled: true, disabledReason: reason } : {});

const STEP_ICON: Record<Step["status"], ReactElement> = {
  running: <Spinner size={12} label="Running" />,
  ok: <Check size={14} {...ICON_STROKE} aria-label={phrase("Done")} className="ai-step-ok" />,
  error: <X size={14} {...ICON_STROKE} aria-label={phrase("Failed")} className="ai-step-error" />,
  confirm: <CircleHelp size={14} {...ICON_STROKE} aria-label={phrase("Needs your answer")} className="ai-step-confirm" />,
};

/**
 * What the request is doing, for as long as it runs. The model's
 * thinking and a tool call's arguments (a whole OpenSCAD program in one
 * write_code) can take minutes and show nothing else, so say which, and for
 * how long.
 */
function LiveStatus({ live }: { live: Pick<LiveRun, "steps" | "draft" | "since" | "wroteAt"> }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.floor((Date.now() - live.since) / 1000);
  const elapsed = secs >= 5 ? ` ${secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${secs % 60} s`}` : "";
  const d = live.draft;
  const text = d
    ? `${d.title}… ${d.chars < 1000 ? `${d.chars}` : `${(d.chars / 1000).toFixed(1)}k`} characters so far`
    : live.steps.some((s) => s.status === "running")
      ? `Working on the model…${elapsed}`
      : isWriting(live)
        ? "Writing…"
        : `Thinking…${elapsed}`;
  return <p className="ai-thinking"><Spinner size={12} label="Working" /> {text}</p>;
}

/** Seconds on the current step, for the eye only: a screen reader hears the start and the end, not every tick. */
function Secs({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((Date.now() - since) / 1000);
  return s > 0 ? <span className="ai-phone-secs" aria-hidden="true">{s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}</span> : null;
}

function StepList({ steps, live }: { steps: Step[]; live?: boolean }) {
  if (!steps.length) return null;
  const list = (
    <ol className="ai-steps">
      {steps.map((s) => (
        <li key={s.id} className={`ai-step ai-step--${s.status}`} title={s.detail}>
          <span className="ai-step-icon">{STEP_ICON[s.status]}</span>
          <span className="ai-step-title">{s.title}</span>
          {s.detail && <span className="ai-step-detail">{s.detail}</span>}
        </li>
      ))}
    </ol>
  );
  if (live) return list;
  const failed = steps.filter((s) => s.status === "error").length;
  const title = `${steps.length} step${steps.length === 1 ? "" : "s"}${failed ? ` · ${failed} retried` : ""}`;
  return (
    <Collapsible title={title} className="ai-steps-box" defaultOpen={false}>
      {list}
    </Collapsible>
  );
}

const VERB: Record<ChangeItem["verb"], { label: string; tone: BadgeTone }> = {
  added: { label: "Added", tone: "success" },
  changed: { label: "Changed", tone: "accent" },
  deleted: { label: "Deleted", tone: "danger" },
  variable: { label: "Variable", tone: "neutral" },
  configuration: { label: "Configuration", tone: "neutral" },
};

function ChangeCard({ changes, undone, undoReason, showReason, showLabel, onUndo, onShow }: {
  changes: ChangeSummary;
  undone: boolean;
  undoReason: string | null;
  showReason: string | null;
  showLabel: string;
  onUndo(): void;
  onShow?(): void;
}) {
  return (
    <section className={`ai-change${undone ? " is-undone" : ""}`} aria-label={changes.title}>
      <header className="ai-change-head">
        <Sparkles size={14} {...ICON_STROKE} aria-hidden="true" />
        <span className="ai-change-title">{changes.title}</span>
        {undone && <Badge size="sm" tone="neutral">{phrase("Undone")}</Badge>}
      </header>
      <ul className="ai-change-list">
        {changes.items.slice(0, 12).map((item, i) => {
          const Glyph = item.kind ? featureKindIcon(item.kind, item.operation) : Sparkles;
          return (
            <li key={`${item.verb}-${item.id ?? item.name}-${i}`} className="ai-change-row">
              <Glyph size={16} aria-hidden="true" className="ai-change-glyph" />
              <span className="ai-change-name">{item.name}</span>
              {item.detail && <span className="ai-change-detail">{item.detail}</span>}
              <Badge size="sm" tone={VERB[item.verb].tone} variant="soft">{VERB[item.verb].label}</Badge>
            </li>
          );
        })}
        {changes.items.length > 12 && <li className="ai-change-more">{phrase("and")} {changes.items.length - 12} more</li>}
      </ul>
      <div className="ai-change-actions">
        <Button size="sm" variant="secondary" icon={Undo2} onClick={onUndo} {...off(undoReason)}>{phrase("Undo")}</Button>
        {onShow && <Button size="sm" variant="ghost" icon={ListTree} onClick={onShow} {...off(showReason)}>{showLabel}</Button>}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ settings

/** The model context going with a message: what it is, its token cost, and (while composing) a way to drop it. */
function ContextChip({ chip, onRemove }: { chip: { label: string; text: string; tokens: number }; onRemove?: () => void }) {
  const fields = (() => {
    const parts: string[] = [];
    const modelMatch = /<model_context>\n([\s\S]*?)\n<\/model_context>/.exec(chip.text);
    if (modelMatch) {
      try {
        const p = JSON.parse(modelMatch[1]) as { picked?: unknown[]; features?: unknown[]; tab?: { name?: string } };
        if (p.tab?.name) parts.push(p.tab.name);
        if (p.picked?.length) parts.push(`${p.picked.length} picked`);
        if (p.features) parts.push(`${p.features.length} features`);
      } catch {
        /* ignore */
      }
    }
    const annotMatch = /<annotated_regions>\n([\s\S]*?)\n<\/annotated_regions>/.exec(chip.text);
    if (annotMatch) {
      try {
        const a = JSON.parse(annotMatch[1]) as { regions?: unknown[] };
        if (a.regions?.length) parts.push(`${a.regions.length} annotated region${a.regions.length === 1 ? "" : "s"}`);
      } catch {
        /* ignore */
      }
    }
    return parts.join(" · ");
  })();
  return (
    <ul className={`ai-chips${onRemove ? " ai-chips--composer" : ""}`} aria-label={phrase("Model context")}>
      <li data-chip="context" className="ai-chip ai-chip--context" title={`${chip.label}\n${fields}`}>
        <span className="ai-chip-main" role="group" aria-label={`${chip.label}: ${fields}, about ${tokensText(chip.tokens)} tokens`}>
          <span className="ai-chip-icon"><ListTree size={16} {...ICON_STROKE} aria-hidden /></span>
          <span className="ai-chip-text">
            <span className="ai-chip-head">
              <span className="ai-chip-name">{chip.label}</span>
              <span className="ai-chip-cost">≈{tokensText(chip.tokens)} tokens</span>
            </span>
            <span className="ai-chip-meta">{fields}</span>
          </span>
        </span>
        {onRemove && <IconButton size={24} icon={X} label={`Remove ${chip.label.toLowerCase()}`} onClick={onRemove} />}
      </li>
    </ul>
  );
}


/** "5 min ago", "Yesterday", "12 Mar": when a chat was last changed. */
function whenOf(ms: number, now = Date.now()): string {
  const min = Math.round((now - ms) / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  const d = new Date(ms), today = new Date(now);
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now - 86400000);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
}

/**
 * The History button: this item's past chats, newest first. Opening one shows it and lets the
 * user carry on in it; the open chat is marked. Deleting asks once, in the row.
 */
function ChatHistory({ item, current, busy }: { item: string; current: string; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useSyncExternalStore(useCallback((f: () => void) => watchChats(item, f), [item]), () => chatList(item));
  useEffect(() => {
    if (open) void refreshChats(item);
  }, [open, item]);
  const pick = async (c: ChatMeta) => {
    setProblem(null);
    try {
      await resumeChat(item, c.id);
      setOpen(false);
    } catch (e) {
      setProblem(`Couldn't open this chat: ${friendlyError(e)}`);
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setAsked(null);
        setProblem(null);
      }}
      side="bottom"
      align="end"
      label="Chat history"
      className="ai-history"
      trigger={
        <IconButton
          label="Chat history"
          icon={History}
          size={24}
          pressed={open}
          disabled={busy || list.length === 0}
          disabledReason={busy ? "Stop the assistant first." : "No past chats here yet."}
        />
      }
    >
      <p className="ai-history-head">{phrase("Chats about this item")}</p>
      <ul className="ai-history-list">
        {list.map((c) => {
          const isOpen = chatKeyOf(item, c.id) === current;
          return (
            <li key={c.id} className={`ai-history-row${isOpen ? " is-open" : ""}`}>
              <button type="button" className="ai-history-pick" onClick={() => void pick(c)} aria-current={isOpen || undefined}>
                <span className="ai-history-title">{c.title}</span>
                <span className="ai-history-meta">
                  {whenOf(c.updated)} · {c.count} {c.count === 1 ? "message" : "messages"}
                  {isOpen ? " · open" : ""}
                </span>
              </button>
              {asked === c.id ? (
                <Button size="sm" variant="danger" onClick={() => void deleteChat(item, c.id).then(() => setAsked(null))}>
                  {phrase("Delete")}
                </Button>
              ) : (
                <IconButton label={`Delete “${c.title}”`} icon={Trash2} size={24} onClick={() => setAsked(c.id)} />
              )}
            </li>
          );
        })}
      </ul>
      {problem && <p className="ai-history-problem" role="alert">{problem}</p>}
    </Popover>
  );
}
