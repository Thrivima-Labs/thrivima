/**
 * Component assistant: a chat that sees the feature tree, bodies and
 * selection, and edits the document through the same ops a person uses.
 */
import { phrase } from "../i18n";
import { Camera, CircleAlert, Eraser, Gauge, ImagePlus, Mic, Pencil, Settings2, Sparkles } from "lucide-react";
import { type FormEvent, type KeyboardEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { requestVoice } from "./voice/launch";
import { requestAd } from "./ads/adRequest";
import { clearActiveStudio, setActiveStudio } from "./activeStudio";
import { Button, EmptyState, Field, friendlyError, IconButton, Input, Select, Spinner, Textarea, toast, useCommands, useDock, useDockPanel } from "../ui";
import { ICON_STROKE } from "../ui/components/cx";
import { askAssistant, onAssistantAsk } from "./ask";
import { buildViewContext, type ViewContextInput } from "@graphicad/ai-core";
import { complete, snapshotLine, type ChatMessage } from "./client";
import { Markdown } from "./Markdown";
import { looksFormatted } from "./markdownParse";
import { AI_PRESETS, isAnthropic, loadAiSettings, needsApiKey, presetOf, ready, saveAiSettings, type AiSettings } from "./settings";
import type { StudioApi } from "./tools";
import type { AgentSurface } from "./agent/AgentPanel";
import { usePhoneChat } from "./phoneChat";
import { COMPACT_QUERY } from "../ui/lib/media";
import { part, partsHeldUp, watchLine } from "../ui/lib/parts";

const MODEL_ERROR: Parameters<typeof friendlyError>[1] = {
  upstream_error: (info) =>
    info.message && /model host|api key|base_url|model/i.test(info.message)
      ? cap(info.message)
      : "The model host rejected the request. Check the API key, model name and base URL.",
  502: "The model host did not respond. Check the base URL and that the Thrivima server can reach it.",
};

// The agent (validated tools, verified transactions, change cards) loads with the panel, not with the Component.
const AgentPanel = lazy(part(() => import("./agent/AgentPanel")));

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/[.!?]*$/, (p) => p || ".");

/**
 * While the agent's chunk loads. On a phone the chat bar is on screen from the start (docs/design/mobile-chat.md
 * §4.1 d): its Tools button and a message box of the same height, so nothing moves when the chat arrives. Styled
 * here, not in the chunk's stylesheet, which has not loaded yet.
 */
function AssistantLoading() {
  const phone = usePhoneChat();
  const held = useSyncExternalStore(watchLine, partsHeldUp, () => false);
  if (!phone) return <div className="ai-panel"><p className="ai-thinking"><Spinner size={12} label="Loading the assistant" /></p></div>;
  return (
    <div className="ai-panel" style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 6, height: 64, padding: "8px 10px", boxSizing: "border-box" }}>
      {phone.lead}
      <textarea className="ui-textarea" rows={1} disabled aria-label={phrase("Message the assistant")} placeholder={phrase(held ? "Waiting for the internet" : "Loading the assistant…")} style={{ flex: 1, height: 48, resize: "none", borderRadius: 24, padding: "12px 16px" }} />
    </div>
  );
}

/** Talk starts in the chat bar on phones and tablets, without opening the chat over the model. */
const startTalk = (dock: ReturnType<typeof useDock>) => {
  if (!window.matchMedia?.(COMPACT_QUERY).matches) dock.open("assistant");
  requestVoice();
};

export function useAssistantPanel(api: StudioApi, deps: unknown[] = []): void {
  const dock = useDock();
  useEffect(() => {
    setActiveStudio(api);
    return () => clearActiveStudio(api);
  }, [api]);
  useDockPanel(
    {
      id: "assistant",
      label: "Assistant",
      icon: Sparkles,
      group: "tab",
      order: 5,
      render: () => (
        <Suspense fallback={<AssistantLoading />}>
          <AgentPanel api={api} />
        </Suspense>
      ),
    },
    [api, ...deps],
  );
  useCommands(
    "tab",
    [
      { id: "panel.assistant", label: "Assistant", group: "panel", icon: Sparkles, keywords: ["ai", "chat", "model", "agent", "claude", "anthropic", "deepseek", "openai", "openrouter", "ollama"], description: "Open the assistant: describe a part or a change and it builds it, checked step by step, as one undo step", run: () => dock.open("assistant") },
      {
        id: "assistant.voice", label: "Talk with Gemini (voice)", group: "panel", icon: Mic, keywords: ["voice", "talk", "speak", "mic", "microphone", "gemini", "draw", "doodle", "point"],
        description: "Start a voice conversation: say what to build, and draw on the model to point at where",
        run: () => startTalk(dock),
      },
      {
        id: "assistant.advertise", label: "Generate image", group: "panel", icon: ImagePlus,
        keywords: ["generate image", "picture", "photo", "render", "advertisement", "ad", "product photo", "listing", "marketing", "nano banana", "google ai", "gemini", "image"],
        description: "Make pictures of a part with Google AI (Nano Banana): four product shots to choose from and download, or describe your own in the Assistant",
        run: (args) => {
          const given = (args as { part?: unknown } | undefined)?.part;
          const snap = api.snapshot();
          const selected = snap.selection.find((r) => r.startsWith("body:"))?.slice(5);
          const only = snap.result?.bodies.length === 1 ? snap.result.bodies[0].id : undefined;
          const part = typeof given === "string" ? given : selected ?? only;
          if (!part) return void toast({ title: "Pick a part first", description: "Right-click a part, then choose Generate image." });
          dock.open("assistant");
          requestAd({ part });
        },
      },
      ...captureCommands(() => dock.open("assistant"), () => api.viewContext?.() ?? null),
    ],
    [],
  );
}

/**
 * "Capture window as context" and "Improve performance": open the Assistant
 * with a picture of the view (the selection outlined) and the model context;
 * the second adds the rebuild profile. They run only when chosen.
 */
export function captureCommands(open: () => void, context: () => ViewContextInput | null) {
  const capture = (perf: boolean, annotate = false) => {
    open();
    askAssistant({
      prompt: perf ? "Suggest concrete changes that make this model rebuild faster, using the rebuild profile, slowest first." : "",
      capture: { outline: true, ...(annotate ? { annotate: true } : {}) },
      context: () => {
        const input = context();
        return input ? buildViewContext(input, { perf, capturedAt: new Date().toISOString() }) : null;
      },
      contextLabel: perf ? "Model context + rebuild profile" : "Model context",
    });
  };
  return [
    {
      id: "ai.captureWindow", label: "Capture window as context", group: "panel" as const, icon: Camera, keywords: ["ai", "screenshot", "picture", "view", "context", "assistant"],
      description: "Attach a picture of the view (the selection outlined) and the model context to your next message to the Assistant. Nothing is captured until you run this.",
      run: () => capture(false, false),
    },
    {
      id: "ai.captureAnnotate", label: "Capture & annotate window as context", group: "panel" as const, icon: Pencil, keywords: ["ai", "annotate", "draw", "region", "mark", "highlight", "box", "arrow", "screenshot", "picture", "view", "context", "assistant"],
      description: "Capture the active view and draw numbered regions (box, lasso, circle, arrow, pin) with notes before attaching, grounded to the underlying 3D faces and edges.",
      run: () => capture(false, true),
    },
    {
      id: "ai.improvePerformance", label: "Improve performance", group: "panel" as const, icon: Gauge, keywords: ["ai", "slow", "rebuild", "speed", "profile", "performance"],
      description: "Ask the Assistant how to make this model rebuild faster: it gets a picture of the view and the rebuild profile (time per feature, the slowest ten, body and face counts).",
      run: () => capture(true, false),
    },
  ];
}

/** The Assistant dock panel for a tab that brings its own surface (OpenSCAD). */
export function useAgentSurfacePanel(surface: AgentSurface, deps: unknown[] = [], o: { description?: string; context?: () => ViewContextInput | null } = {}): void {
  const dock = useDock();
  useDockPanel(
    {
      id: "assistant",
      label: "Assistant",
      icon: Sparkles,
      group: "tab",
      order: 5,
      render: () => (
        <Suspense fallback={<AssistantLoading />}>
          <AgentPanel surface={surface} />
        </Suspense>
      ),
    },
    [surface, ...deps],
  );
  useCommands(
    "tab",
    [
      { id: "panel.assistant", label: "Assistant", group: "panel", icon: Sparkles, keywords: ["ai", "chat", "model", "agent", "claude", "anthropic", "deepseek", "openai", "openrouter", "ollama", "openscad", "code"], description: o.description ?? "Open the assistant: describe a model or a change and it writes the OpenSCAD code, rendered and checked step by step, as one undo step", run: () => dock.open("assistant") },
      ...(o.context ? captureCommands(() => dock.open("assistant"), o.context) : []),
      // A tab whose assistant can change it (an assembly) talks too, and pictures itself.
      ...(surface.workspace
        ? [{
            id: "assistant.voice", label: "Talk with Gemini (voice)", group: "panel" as const, icon: Mic, keywords: ["voice", "talk", "speak", "mic", "microphone", "gemini"],
            description: "Start a voice conversation: say what to change or show",
            run: () => startTalk(dock),
          }]
        : []),
      ...(surface.picture
        ? [{
            id: "assistant.advertise", label: "Generate image", group: "panel" as const, icon: ImagePlus,
            keywords: ["generate image", "picture", "photo", "render", "advertisement", "product photo", "marketing", "nano banana", "google ai", "gemini", "image"],
            description: "Make pictures of what the view shows with Google AI (Nano Banana): four to choose from and download, or describe your own in the Assistant",
            run: (args?: unknown) => {
              dock.open("assistant");
              const prompt = (args as { prompt?: unknown } | undefined)?.prompt;
              requestAd({ prompt: typeof prompt === "string" ? prompt : undefined });
            },
          }]
        : []),
    ],
    [!!surface.workspace, !!surface.picture],
  );
}

export function AssistantPanel({ api }: { api: StudioApi }) {
  const [settings, setSettings] = useState<AiSettings>(loadAiSettings);
  const [screen, setScreen] = useState<"chat" | "settings">(ready(loadAiSettings()) ? "chat" : "settings");
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const snap = api.snapshot();
  const context = snapshotLine(snap);
  const configured = ready(settings);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [history, busy]);

  useEffect(() => onAssistantAsk((ask) => {
    setScreen("chat");
    setDraft((d) => (d.trim() ? `${d.trim()}\n${ask.prompt}` : ask.prompt));
    requestAnimationFrame(() => inputRef.current?.focus());
  }), []);

  const send = async (text: string) => {
    const prompt = text.trim();
    if (!prompt || busy) return;
    if (!ready(settings)) {
      setScreen("settings");
      setError("Set a model and base URL first.");
      return;
    }
    setError(null);
    setDraft("");
    setHistory((h) => [...h, { role: "user", content: prompt }]);
    setBusy(true);
    try {
      const reply = await complete(api, history, prompt, settings);
      setHistory((h) => [...h, { role: "assistant", content: reply }]);
    } catch (e) {
      setError(friendlyError(e, MODEL_ERROR));
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && ((e.metaKey || e.ctrlKey) || (!e.shiftKey && !e.altKey))) {
      e.preventDefault();
      if (!busy && !api.readOnly && draft.trim()) void send(draft);
    }
  };

  return (
    <div className="ai-panel">
      <div className="ai-toolbar">
        <p className="ai-context" title={context}>{context}</p>
        <IconButton label="Settings" icon={Settings2} size={24} pressed={screen === "settings"} onClick={() => setScreen((s) => (s === "settings" ? "chat" : "settings"))} />
        <IconButton
          label="New chat"
          icon={Eraser}
          size={24}
          disabled={history.length === 0 && !error}
          disabledReason="There is nothing to clear."
          onClick={() => { setHistory([]); setError(null); setScreen("chat"); }}
        />
      </div>
      {screen === "settings" ? (
        <SettingsForm
          value={settings}
          onChange={(next) => {
            setSettings(next);
            saveAiSettings(next);
          }}
          onDone={() => setScreen("chat")}
        />
      ) : (
        <>
          <div ref={logRef} className="ai-log" aria-live="polite">
            {history.length === 0 && !busy && (
              <EmptyState
                size="sm"
                icon={Sparkles}
                title={configured ? "Ask the assistant" : "Set up a model"}
                description={configured
                  ? "Right-click a face or part and choose Ask assistant, or type here. The feature tree, selection and bodies go with every message."
                  : "Add a DeepSeek, OpenAI, OpenRouter, Ollama or custom endpoint. The key stays in this browser."}
                primary={configured ? undefined : { label: "Open settings", onClick: () => setScreen("settings") }}
              />
            )}
            {history.map((m, i) => (
              <div key={`${m.role}-${i}`} className={`ai-msg ai-msg--${m.role}`}>
                <Markdown text={m.content} />
              </div>
            ))}
            {busy && <p className="ai-thinking">{phrase("Working on the model…")}</p>}
          </div>
          {error && (
            <p className="ai-error" role="alert">
              <CircleAlert size={14} {...ICON_STROKE} />
              {error}
            </p>
          )}
          <form className="ai-composer" onSubmit={onSubmit}>
            <Textarea
              aria-label={phrase("Message the assistant")}
              placeholder={api.readOnly ? "This document is view only." : "Add an M5 through hole on the selected face…"}
              value={draft}
              rows={2}
              autoGrow
              maxRows={8}
              ref={inputRef}
              disabled={busy || api.readOnly}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
            {looksFormatted(draft) && (
              <div className="ai-preview" aria-label={phrase("Formatted preview")}>
                <p className="ai-preview-label">{phrase("Preview")}</p>
                <Markdown text={draft} />
              </div>
            )}
            <div className="ai-composer-actions">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={busy}
                disabled={api.readOnly || !draft.trim()}
                disabledReason={api.readOnly ? "This document is view only." : "Write a message first"}
              >
                {phrase("Send")}
              </Button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}

function SettingsForm({ value, onChange, onDone }: { value: AiSettings; onChange: (s: AiSettings) => void; onDone: () => void }) {
  const preset = presetOf(value);
  const keyNeeded = needsApiKey(value);
  const options = useMemo(() => AI_PRESETS.map((p) => ({ value: p.id, label: p.label })), []);
  const onPreset = useCallback((id: string) => {
    const p = AI_PRESETS.find((x) => x.id === id);
    if (!p || p.id === "custom") {
      onChange({ ...value });
      return;
    }
    onChange({ ...value, baseUrl: p.baseUrl, model: p.model });
  }, [onChange, value]);

  return (
    <form
      className="ai-settings"
      onSubmit={(e) => {
        e.preventDefault();
        onDone();
      }}
    >
      <p className="ai-hint">{phrase("The API key is stored only in this browser and is sent with each chat request. It is never written into the document or the Thrivima server.")}</p>
      <Field label="Provider">
        <Select value={preset} onValueChange={onPreset} options={options} />
      </Field>
      <Field label="Base URL" hint="OpenAI-compatible root, for example https://api.deepseek.com">
        <Input value={value.baseUrl} onChange={(e) => onChange({ ...value, baseUrl: e.target.value })} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Model">
        <Input value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value })} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="API key" hint={keyNeeded ? "Required for this host." : "Optional for a local host."}>
        <Input type="password" value={value.apiKey} onChange={(e) => onChange({ ...value, apiKey: e.target.value })} autoComplete="off" />
      </Field>
      {isAnthropic(value) && (
        <Field label="Workspace ID" hint="Optional. Needed when the key is not scoped to a workspace: the workspace's ID from the Anthropic Console (Settings → Workspaces).">
          <Input value={value.workspaceId ?? ""} onChange={(e) => onChange({ ...value, workspaceId: e.target.value })} placeholder={phrase("wrkspc_…")} autoComplete="off" spellCheck={false} />
        </Field>
      )}
      <div className="ai-settings-actions">
        <Button type="submit" variant="primary" size="sm" disabled={!value.baseUrl.trim() || !value.model.trim()} disabledReason="A base URL and model name are required">
          {phrase("Done")}
        </Button>
      </div>
    </form>
  );
}
