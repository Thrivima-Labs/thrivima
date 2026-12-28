/**
 * The Assistant's setup, in the order a person thinks about it: is it ready,
 * the Gemini key (talking, typing and images on one key), then who answers
 * typed messages. Hosts, protocols and model ids sit under Advanced: most
 * people never need them, and seeing them first is what made setup look hard.
 */
import { phrase } from "../i18n";
import { CircleCheck, CircleDashed, ExternalLink } from "lucide-react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Field, Input, RadioCards, Segmented, Select, usePhone } from "../ui";
import { Collapsible } from "../ui/components/Panel";
import { ICON_STROKE } from "../ui/components/cx";
import { KeyField } from "./SavedKeyField";
import { OPENROUTER_KEYS_URL, openRouterModels, type OpenRouterModel } from "./openrouter";
import { platformModelFor } from "./agent/llm";
import { defaultPlatformModel, platformState, subscribePlatform } from "./platform";
import { AI_PRESETS, isAnthropic, isGemini, isOpenRouter, isPlatform, loadGatewayModels, needsApiKey, PLATFORM_BASE, presetOf, serverLends, visionOf, type AiSettings } from "./settings";
import { ElevenSettings } from "./voice/ElevenSettings";
import { currentElevenUsage, hasServerEleven, loadVoiceSettings, saveVoiceSettings, subscribeServerGemini, VOICE_NAMES, type VoiceEngine, type VoiceSettings } from "./voice/voiceSettings";

/** How Talk works: who hears and speaks, and who builds. */
const ENGINE_CHOICES: { value: VoiceEngine; label: string; description: string }[] = [
  { value: "live", label: "Gemini does everything", description: "Gemini Live hears you, builds with its own tools and answers. The quickest replies." },
  { value: "relay", label: "Gemini voice + your typing model", description: "Gemini only hears and speaks; the model chosen under Typing builds, with its steps and undo. Cheaper on long sessions." },
  { value: "eleven", label: "ElevenLabs voice + your typing model", description: "ElevenLabs hears and speaks, on Thrivima's key or your own; the model chosen under Typing builds." },
];

export const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";

type Family = "platform" | "gemini" | "claude" | "openai" | "other";
const FAMILIES: { value: Family; label: string }[] = [
  { value: "gemini", label: "Gemini" },
  { value: "claude", label: "Claude" },
  { value: "openai", label: "OpenAI" },
  { value: "other", label: "Other" },
];

export function familyOf(s: AiSettings): Family {
  if (isPlatform(s)) return "platform";
  if (isGemini(s)) return "gemini";
  if (isAnthropic(s)) return "claude";
  return presetOf(s) === "openai" ? "openai" : "other";
}

const presetsOf = (f: Family) =>
  f === "platform"
    ? []
    : AI_PRESETS.filter((p) => (f === "gemini" ? p.provider === "gemini" : f === "claude" ? p.provider === "anthropic" : f === "openai" ? p.provider === "openai" : ["deepseek", "deepseek-pro", "openrouter", "ollama", "custom"].includes(p.id)));

/** Asks Google whether a Gemini key works: the cheapest call there is (one model's name). */
export async function testGeminiKey(key: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key.trim() } });
    if (r.ok) return { ok: true, text: "The key works." };
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    const said = j.error?.message ?? r.statusText;
    if (r.status === 429) return { ok: false, text: `The key is valid, but its quota or spending cap is used up: ${said}` };
    return { ok: false, text: `Google refused this key (${r.status}): ${said}` };
  } catch {
    return { ok: false, text: "Google could not be reached. Check the network and try again." };
  }
}

function Status({ ready, label, detail }: { ready: boolean; label: string; detail: string }) {
  const Icon = ready ? CircleCheck : CircleDashed;
  return (
    <li className={`ai-setup-status-row${ready ? " is-ready" : ""}`}>
      <Icon size={16} {...ICON_STROKE} aria-hidden="true" />
      <span className="ai-setup-status-label">{label}</span>
      <span className="ai-setup-status-detail">{detail}</span>
    </li>
  );
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="ai-setup-section" aria-label={title}>
      <h3 className="ai-setup-title">{title}</h3>
      {hint && <p className="ai-hint">{hint}</p>}
      {children}
    </section>
  );
}

export interface AiSetupProps {
  settings: AiSettings;
  onSettings: (s: AiSettings) => void;
  /** This surface can talk (a Component or an assembly). */
  canTalk: boolean;
  /** The server lends its Gemini key (Talk and Gemini typing work without one here). */
  serverGemini: boolean;
  /** Typed messages have a model that will answer them. */
  typingReady: boolean;
  onDone: () => void;
}

export function AiSetup({ settings, onSettings, canTalk, serverGemini, typingReady, onDone }: AiSetupProps) {
  const phone = usePhone();
  const [voice, setVoice] = useState<VoiceSettings>(loadVoiceSettings);
  const [test, setTest] = useState<{ busy: boolean; ok?: boolean; text?: string }>({ busy: false });
  const saveVoice = (next: VoiceSettings) => {
    setVoice(next);
    saveVoiceSettings(next);
    setTest({ busy: false });
  };
  const eleven = useSyncExternalStore(subscribeServerGemini, hasServerEleven, () => false);
  // A server that answers for ElevenLabs (signed in, or a guest on its key): the choice is offered, and a
  // signed-in user without the platform's key can bring their own.
  const elevenUsage = useSyncExternalStore(subscribeServerGemini, currentElevenUsage, () => null);
  const offerEleven = eleven || (!!elevenUsage && elevenUsage.tier !== "guest");
  const ownGemini = !!voice.apiKey.trim();
  // ElevenLabs hears and speaks: nothing of Gemini's is used for Talk.
  const elevenTalk = canTalk && voice.engine === "eleven" && offerEleven;
  const plat = useSyncExternalStore(subscribePlatform, platformState, platformState);
  const platModels = plat.models ?? [];
  const tp = plat.teamPolicy;
  const byokBlocked = tp?.allow_member_byok === false;
  const hasTeamModels = platModels.some((m) => m.source === "team");
  const effectiveServerGemini = serverGemini || !!tp?.team_voice?.has_gemini_key;
  const effectiveOwnGemini = !byokBlocked && ownGemini;
  const geminiReady = effectiveOwnGemini || (effectiveServerGemini && (tp?.show_thrivima_default !== false || !!tp?.team_voice?.has_gemini_key));
  const platform = byokBlocked || isPlatform(settings);
  const platHit = platform ? platModels.find((m) => m.id === settings.model.trim() || m.model === settings.model.trim()) : undefined;
  const managedLabel = hasTeamModels && tp?.show_thrivima_default === false ? (platModels[0]?.org_name || "Team AI") : hasTeamModels ? "Team & Thrivima" : "Thrivima";
  const familyOptions = useMemo(
    () => (byokBlocked ? [{ value: "platform" as const, label: managedLabel }] : platModels.length > 0 || platform ? [{ value: "platform" as const, label: managedLabel }, ...FAMILIES] : FAMILIES),
    [byokBlocked, managedLabel, platModels.length, platform],
  );
  const family: Family = byokBlocked ? "platform" : familyOf(settings);
  const preset = presetOf(settings);
  const presets = useMemo(() => presetsOf(family), [family]);
  const pick = (id: string) => {
    const p = AI_PRESETS.find((x) => x.id === id);
    // A gateway comes back with the model last picked on it.
    if (p && p.id !== "custom") onSettings({ ...settings, baseUrl: p.baseUrl, model: p.anyModel ? loadGatewayModels()[p.provider] ?? p.model : p.model, ...(platform ? { keyOnServer: false } : {}) });
    else onSettings({ ...settings, baseUrl: "", model: "", ...(platform ? { apiKey: "", keyOnServer: false } : {}) });
  };
  const pickFamily = (f: Family) => {
    if (f === family) return;
    if (f === "platform") {
      const m = defaultPlatformModel() ?? platModels[0];
      if (m) onSettings({ baseUrl: PLATFORM_BASE, model: m.id, apiKey: "" });
      return;
    }
    // The family's first model; for Other, DeepSeek (a key and nothing else to fill in).
    pick(presetsOf(f)[0].id);
  };
  // The server's key runs Gemini 4 only (api/gemini.rs): Gemma on Google's API needs the user's own.
  const lent = serverGemini && serverLends(settings);
  // Nothing of the person's own is in use, and messages are answered: by the plan's model, whatever these settings still
  // name from before the plan had models (llm.ts platformModelFor). "Needs the Gemini key" was untrue then.
  const ownTyping = !!settings.apiKey.trim() || !!settings.keyOnServer || (family === "gemini" && ownGemini);
  const planModel = platHit ?? (!platform && !ownTyping && serverLends(settings) ? platModels.find((m) => m.id === platformModelFor(settings) || m.model === platformModelFor(settings)) : undefined);
  const included = typingReady && !!planModel;
  const typingSource = included && !platform
    ? planModel?.source === "team"
      ? `${planModel.org_name ? `${planModel.org_name}'s` : "your team's"} key`
      : "Thrivima's keys"
    : platform
      ? platHit?.source === "team"
        ? `${platHit.org_name ? `${platHit.org_name}'s` : "your team's"} key`
        : platHit || typingReady
          ? "Thrivima's keys"
          : "not available on this plan"
    : family === "gemini"
      ? settings.apiKey.trim() || settings.keyOnServer
        ? "its own key"
        : ownGemini
          ? "your Gemini key"
          : lent
            ? "Thrivima's Gemini key"
            : "needs the Gemini key above"
      : settings.keyOnServer
        ? "your saved key"
        : settings.apiKey.trim() || !needsApiKey(settings)
          ? "your key"
          : "needs a key";
  const presetHit = AI_PRESETS.find((p) => p.id === preset && p.id !== "custom");
  const typingName = included
    ? planModel.label
    : platform
    ? platHit?.label ?? "Thrivima AI"
    : presetHit?.anyModel
      ? `${settings.model.trim() || "a model"} via ${presetHit.short}`
      : presetHit?.short ?? (settings.model.trim() || "a custom model");
  const custom = !platform && preset === "custom";
  const openRouter = !platform && isOpenRouter(settings);

  const details = (
    <>
      {byokBlocked && (
        <p className="ai-hint" role="status">
          {`AI models and API keys are managed by ${tp?.byok_disabled_by || "your team"}. Contact a team admin to add or change models.`}
        </p>
      )}
      <ul className="ai-setup-status" aria-label={phrase("What is set up")}>
        {canTalk && (voice.engine === "eleven" && offerEleven ? (
          <Status ready={typingReady && eleven} label="Talk" detail={!eleven ? (byokBlocked ? "ElevenLabs voice: not configured by your team" : "ElevenLabs voice: needs your ElevenLabs key") : typingReady ? `ElevenLabs voice, ${typingName} builds` : "ElevenLabs voice: needs a typing model to build"} />
        ) : (
          <Status
            ready={geminiReady && (voice.engine !== "relay" || typingReady)}
            label="Talk"
            detail={!geminiReady ? (byokBlocked ? "Gemini voice: not configured by your team" : "needs a Gemini key") : `Gemini${voice.engine === "relay" ? ` voice, ${typingName} builds` : ""}, ${effectiveOwnGemini ? "your key" : tp?.team_voice?.has_gemini_key ? `${tp.team_voice.org_name}'s key` : "Thrivima's key"}`}
          />
        ))}
        <Status ready={typingReady} label="Typing" detail={typingReady ? `${typingName}, ${typingSource}` : `${typingName}: ${typingSource}`} />
      </ul>

      {canTalk && (
        // Who hears and speaks comes first: it decides whether the Gemini key below is used for talking at all.
        <Section title={phrase("Talk")} hint={phone ? "Speak to the assistant with the Talk button next to the message box." : "Speak to the assistant with the Talk button on any workspace or in the Assistant toolbar."}>
          <RadioCards
            label="How Talk works"
            value={voice.engine === "eleven" && !offerEleven ? "live" : voice.engine}
            onValueChange={(v) => saveVoice({ ...voice, engine: v as VoiceEngine })}
            options={ENGINE_CHOICES.filter((c) => c.value !== "eleven" || offerEleven)}
          />
          {elevenTalk && (
            <p className={`ai-hint${typingReady && eleven ? " ai-hint--ok" : " ai-hint--warn"}`} role="status">
              {!eleven
                ? byokBlocked
                  ? "ElevenLabs is not configured by your team administrator."
                  : "ElevenLabs isn't on Thrivima's key on this server: save your own ElevenLabs key below."
                : typingReady
                  ? `ElevenLabs hears and speaks${elevenUsage?.source === "own" ? " on your key" : elevenUsage?.source === "team" ? ` on ${elevenUsage.org_name || "your team"}'s key` : " on Thrivima's key"}, and ${typingName} (under Typing) builds.`
                  : "Choose a typing model below: it does the building."}
            </p>
          )}
          {elevenTalk && <ElevenSettings voice={voice} onVoice={saveVoice} allowOwnKey={!byokBlocked} />}
        </Section>
      )}

      {(!byokBlocked || (canTalk && !elevenTalk)) && (
      <Section
        title={phrase("Google Gemini")}
        hint={
          byokBlocked ? (
            <>Voice settings for Gemini Talk (managed on {tp?.team_voice?.has_gemini_key ? `${tp.team_voice.org_name}'s` : "Thrivima's"} server key).</>
          ) : (
            <>
              {elevenTalk
                ? `For pictures${family === "gemini" ? " and typing" : ""}; Talk doesn't use it with ElevenLabs.`
                : `One key for ${canTalk ? "talking, typing and pictures" : "typing and pictures"}.`}{" "}
              It is kept in this browser and sent only to Google.
              {effectiveServerGemini && " Optional here: without one, this server's key is used."}
            </>
          )
        }
      >
        {!byokBlocked && (
        <>
        <Field label="Gemini API key">
          <div className="ai-setup-key">
            <Input type="password" value={voice.apiKey} onChange={(e) => saveVoice({ ...voice, apiKey: e.target.value })} placeholder={phrase("Paste your key")} autoComplete="off" spellCheck={false} />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!ownGemini || test.busy}
              disabledReason={test.busy ? "Testing…" : "Paste a key first."}
              onClick={() => {
                setTest({ busy: true });
                void testGeminiKey(voice.apiKey).then((r) => setTest({ busy: false, ...r }));
              }}
            >
              {phrase("Test")}
            </Button>
          </div>
        </Field>
        {test.text && (
          <p className={`ai-hint${test.ok ? " ai-hint--ok" : " ai-hint--warn"}`} role="status">
            {test.text}
          </p>
        )}
        {!ownGemini && (
          <a className="ai-setup-link" href={GEMINI_KEY_URL} target="_blank" rel="noreferrer">
            {phrase("Get a free key at Google AI Studio")} <ExternalLink size={12} {...ICON_STROKE} aria-hidden="true" />
          </a>
        )}
        </>
        )}
        {canTalk && !elevenTalk && (
          <Field label="Voice">
            <Select value={voice.voice || "default"} onValueChange={(v) => saveVoice({ ...voice, voice: v === "default" ? "" : v })} options={VOICE_NAMES.map((n) => ({ value: n || "default", label: n || "Model default" }))} />
          </Field>
        )}
        {!byokBlocked && (
        <Collapsible title={phrase("Advanced")} id="ai.setup.gemini-advanced" defaultOpen={false} className="ai-setup-advanced">
          {canTalk && !elevenTalk && (
            <Field label="Voice model" hint="A Gemini Live model. Change it only if Google renames it.">
              <Input value={voice.model} onChange={(e) => saveVoice({ ...voice, model: e.target.value })} autoComplete="off" spellCheck={false} />
            </Field>
          )}
          <Field label="Image model" hint="For Generate image and pictures you ask for in the chat. Images need billing on the key.">
            <Input value={voice.imageModel} onChange={(e) => saveVoice({ ...voice, imageModel: e.target.value })} autoComplete="off" spellCheck={false} />
          </Field>
        </Collapsible>
        )}
      </Section>
      )}

      <Section title={phrase("Typing")} hint="Which model answers what you type in the box below the chat.">
        {!byokBlocked && <Segmented aria-label={phrase("Typing model family")} value={family} onValueChange={(v) => pickFamily(v as Family)} options={familyOptions} fullWidth />}
        {platform ? (
          <>
            {platModels.length > 0 ? (
              <Field label="Model">
                <Select
                  value={platHit?.id ?? platModels[0].id}
                  onValueChange={(id) => onSettings({ baseUrl: PLATFORM_BASE, model: id, apiKey: "" })}
                  options={platModels.map((m) => ({
                    value: m.id,
                    label: m.source === "team" ? `${m.label} (${m.org_name || "Team"})` : `${m.label}${hasTeamModels ? " (Thrivima)" : ""}`,
                  }))}
                />
              </Field>
            ) : (
              <p className="ai-hint ai-hint--warn">No models are enabled for your team yet. Ask a team admin to add a model in Team settings → AI & Usage.</p>
            )}
            <p className="ai-hint">
              {platHit?.source === "team"
                ? `Runs on ${platHit.org_name || "your team"}'s server-managed key — no personal API key needed.`
                : byokBlocked
                  ? "Runs on server-managed keys — no personal API key needed."
                  : "Runs on Thrivima's keys — no API key needed. Pick another provider above to use your own key."}
            </p>
          </>
        ) : (
          <>
            {presets.length > 1 && (
              <Field label={family === "other" ? "Provider" : "Model"}>
                <Select value={presets.some((p) => p.id === preset) ? preset : presets[0].id} onValueChange={pick} options={presets.map((p) => ({ value: p.id, label: p.label.replace(/^(Anthropic |Google )/, "") }))} />
              </Field>
            )}
            {family === "gemini" ? (
              <p className="ai-hint">
                {phrase("Uses the Gemini key above")}{lent ? ", or this server's when that is empty" : serverGemini ? ". This server's own key runs Gemini 4 only" : ""}.
                {/^gemma/i.test(settings.model.trim()) && " Gemma runs on Google's free tier, under its rate limits."}
              </p>
            ) : (
              <KeyField
                value={settings}
                onChange={onSettings}
                keyHint={openRouter ? "Your OpenRouter key (sk-or-…). It is sent only to openrouter.ai." : needsApiKey(settings) ? "Required for this provider." : "Optional for a model on this computer or a private network."}
              />
            )}
            {openRouter && !custom && <OpenRouterModelField settings={settings} onSettings={onSettings} />}
            {custom && <ConnectionFields settings={settings} onSettings={onSettings} />}
          </>
        )}
        <Collapsible title={phrase("Advanced")} id="ai.setup.typing-advanced" defaultOpen={false} className="ai-setup-advanced">
          {!platform && !custom && <ConnectionFields settings={settings} onSettings={onSettings} model={!openRouter} />}
          {!platform && (
            <Field label="Protocol" hint="Automatic: Anthropic's own API for anthropic.com, OpenAI-compatible for everything else. Pick Anthropic for a gateway that speaks it.">
              <Select value={settings.dialect ?? "auto"} onValueChange={(v) => onSettings({ ...settings, dialect: v as AiSettings["dialect"] })} options={[{ value: "auto", label: "Automatic" }, { value: "openai", label: "OpenAI-compatible" }, { value: "anthropic", label: "Anthropic Messages API" }]} />
            </Field>
          )}
          <Field label="Images" hint={`Whether attached images are shown to the model. Automatic: ${visionOf({ model: settings.model, baseUrl: settings.baseUrl }) ? "this model takes images" : "this model is not known to take images"}.`}>
            <Select value={settings.vision ?? "auto"} onValueChange={(v) => onSettings({ ...settings, vision: v as AiSettings["vision"] })} options={[{ value: "auto", label: "Automatic" }, { value: "yes", label: "Yes, it takes images" }, { value: "no", label: "No, text only" }]} />
          </Field>
        </Collapsible>
      </Section>
    </>
  );

  return (
    <form
      className="ai-setup"
      onSubmit={(e) => {
        e.preventDefault();
        onDone();
      }}
    >
      {phone && included ? (
        // Most people on a phone have nothing to set up: that is said first, and their own account is a door below it.
        <>
          <ul className="ai-setup-status" aria-label={phrase("What is set up")}>
            <Status ready label={phrase("Ready")} detail={phrase("Thrivima's AI is included. There is nothing to set up.")} />
          </ul>
          {platModels.length > 1 && (
            <Field label="AI model">
              <Select value={planModel.id} onValueChange={(id) => onSettings({ baseUrl: PLATFORM_BASE, model: id, apiKey: "" })} options={platModels.map((m) => ({ value: m.id, label: m.label }))} />
            </Field>
          )}
          <Collapsible title={phrase("Use my own AI account")} id="ai.setup.own" defaultOpen={false} className="ai-setup-advanced">
            {details}
          </Collapsible>
        </>
      ) : (
        details
      )}

      <div className="ai-settings-actions">
        <Button type="submit" variant="primary" size="sm" disabled={!settings.baseUrl.trim() || !settings.model.trim()} disabledReason="Typing needs a base URL and a model name (under Advanced).">
          {phrase("Done")}
        </Button>
      </div>
    </form>
  );
}

/**
 * OpenRouter's model: any id it serves, typed or picked from its public list. The choice is the point of
 * OpenRouter, so it sits outside Advanced, with whom the messages go through and who bills them.
 */
function OpenRouterModelField({ settings, onSettings }: { settings: AiSettings; onSettings: (s: AiSettings) => void }) {
  const listId = useId();
  const [models, setModels] = useState<OpenRouterModel[]>([]);
  useEffect(() => {
    let live = true;
    void openRouterModels().then((m) => live && setModels(m));
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      <Field label="Model" hint="An OpenRouter model id such as anthropic/claude-sonnet-5.5: pick one from the list or type it. The model must support tool calling.">
        <Input value={settings.model} onChange={(e) => onSettings({ ...settings, model: e.target.value })} list={listId} placeholder="vendor/model" autoComplete="off" spellCheck={false} />
      </Field>
      <datalist id={listId}>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </datalist>
      <p className="ai-hint">Messages go through OpenRouter to this model on your own OpenRouter key; OpenRouter bills the key.</p>
      {!settings.apiKey.trim() && !settings.keyOnServer && (
        <a className="ai-setup-link" href={OPENROUTER_KEYS_URL} target="_blank" rel="noreferrer">
          {phrase("Get a key at OpenRouter")} <ExternalLink size={12} {...ICON_STROKE} aria-hidden="true" />
        </a>
      )}
    </>
  );
}

/** Where typed messages go: the host and the model's exact name. */
function ConnectionFields({ settings, onSettings, model = true }: { settings: AiSettings; onSettings: (s: AiSettings) => void; model?: boolean }) {
  const gemini = isGemini(settings);
  return (
    <>
      <Field label="Base URL" hint={isAnthropic(settings) ? "https://api.anthropic.com/v1" : gemini ? "Google's OpenAI-compatible Gemini root." : "OpenAI-compatible root, for example https://api.openai.com/v1"}>
        <Input value={settings.baseUrl} onChange={(e) => onSettings({ ...settings, baseUrl: e.target.value })} autoComplete="off" spellCheck={false} />
      </Field>
      {model && (
        <Field label="Model">
          <Input value={settings.model} onChange={(e) => onSettings({ ...settings, model: e.target.value })} autoComplete="off" spellCheck={false} />
        </Field>
      )}
    </>
  );
}
