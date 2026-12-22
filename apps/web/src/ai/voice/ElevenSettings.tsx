/**
 * ElevenLabs voice settings: the voice it speaks with, today's minutes on
 * Thrivima's key, and the user's own ElevenLabs key (saved to their account,
 * sealed on the server like the Assistant's saved keys; only its last four
 * characters ever come back). With their own key nothing is counted:
 * ElevenLabs bills them.
 */
import { phrase } from "../../i18n";
import { useState, useSyncExternalStore } from "react";
import { api, ApiError } from "../../api/http";
import { Button, Field, Input, Select } from "../../ui";
import { currentElevenUsage, ELEVEN_VOICES, elevenVoiceOk, minutesText, refreshElevenUsage, subscribeServerGemini, type ElevenUsage, type VoiceSettings } from "./voiceSettings";

const OTHER = "other";
export const ELEVEN_KEYS_URL = "https://elevenlabs.io/app/settings/api-keys";

/** "12 min of 20 left today on Thrivima's key", or how the user's own key is used. */
export function usageLine(u: ElevenUsage | null): string | null {
  if (!u) return null;
  if (u.source === "own") return `On your own ElevenLabs key (••••${u.own_key?.last4 || "…"}): no daily limit here; ElevenLabs bills you.`;
  if (u.source === "team") return `On ${u.org_name ? `${u.org_name}'s` : "your team's"} ElevenLabs key (managed by your team administrator).`;
  if (u.source === "none") return null;
  if (u.budget_s <= 0) return "Your plan has no ElevenLabs minutes on Thrivima's key. Add your own key below.";
  if (u.remaining_s <= 0) return `Today's ${minutesText(u.budget_s)} on Thrivima's key are used up; they come back at midnight (India time).`;
  return `${minutesText(u.remaining_s)} of ${minutesText(u.budget_s)} left today on Thrivima's key (listening and speaking both count).`;
}

export function ElevenSettings({ voice, onVoice, allowOwnKey = true }: { voice: VoiceSettings; onVoice: (v: VoiceSettings) => void; allowOwnKey?: boolean }) {
  const usage = useSyncExternalStore(subscribeServerGemini, currentElevenUsage, () => null);
  const known = ELEVEN_VOICES.some((v) => v.id === voice.elevenVoice);
  const [other, setOther] = useState(!known);
  const [voiceDraft, setVoiceDraft] = useState(() => (known ? "" : voice.elevenVoice));
  const draftTrimmed = voiceDraft.trim();
  const draftInvalid = other && draftTrimmed !== "" && !elevenVoiceOk(draftTrimmed);
  const [key, setKey] = useState("");
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; text?: string }>({ busy: false });
  const signedIn = !!usage && usage.tier !== "guest";
  const line = usageLine(usage);

  const save = async () => {
    setState({ busy: true });
    try {
      await api("PUT", "/voice/eleven/key", { api_key: key.trim() });
      setKey("");
      await refreshElevenUsage();
      setState({ busy: false, ok: true, text: "Saved. Talk and Learn now use your ElevenLabs key." });
    } catch (e) {
      setState({ busy: false, ok: false, text: e instanceof ApiError || e instanceof Error ? e.message : String(e) });
    }
  };
  const remove = async () => {
    setState({ busy: true });
    try {
      await api("DELETE", "/voice/eleven/key");
      await refreshElevenUsage();
      setState({ busy: false, ok: true, text: "Removed from your account." });
    } catch (e) {
      setState({ busy: false, ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="ai-eleven">
      <Field label="ElevenLabs voice">
        <Select
          value={other ? OTHER : voice.elevenVoice || "george"}
          onValueChange={(v) => {
            if (v === OTHER) {
              setOther(true);
              setVoiceDraft(known ? "" : voice.elevenVoice);
              return;
            }
            setOther(false);
            setVoiceDraft("");
            onVoice({ ...voice, elevenVoice: v === "george" ? "" : v });
          }}
          options={[...ELEVEN_VOICES.map((v) => ({ value: v.id || "george", label: `${v.name}: ${v.note}` })), { value: OTHER, label: "Another voice (paste its ID)" }]}
        />
      </Field>
      {other && (
        <Field
          label="Voice ID"
          hint="From ElevenLabs' Voices page (a voice you cloned or designed works with your own key)."
          error={draftInvalid ? "Voice IDs are 8 to 40 letters and digits (e.g. JBFqnCBsd6RMkjVDRZzb)." : undefined}
        >
          <Input
            value={voiceDraft}
            onChange={(e) => {
              const raw = e.target.value;
              setVoiceDraft(raw);
              const v = raw.trim();
              if (elevenVoiceOk(v)) onVoice({ ...voice, elevenVoice: v });
            }}
            onBlur={() => {
              const v = voiceDraft.trim();
              if (v !== voiceDraft) setVoiceDraft(v);
              if (elevenVoiceOk(v)) onVoice({ ...voice, elevenVoice: v });
            }}
            placeholder="e.g. JBFqnCBsd6RMkjVDRZzb"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
      )}
      {line && (
        <p className={`ai-hint${usage && usage.source === "platform" && usage.remaining_s <= 0 ? " ai-hint--warn" : ""}`} role="status">
          {line}
        </p>
      )}
      {signedIn && allowOwnKey && (
        <Field label="Your ElevenLabs key" hint={usage?.own_key ? undefined : "Optional. Saved to your account and used only on Thrivima's server, never sent to this browser again. No daily limit; ElevenLabs bills you."}>
          {usage?.own_key ? (
            <div className="ai-setup-key">
              <Input value={`Saved ••••${usage.own_key.last4 || ""}`} readOnly aria-label={phrase("Your saved ElevenLabs key")} />
              <Button type="button" size="sm" variant="secondary" disabled={state.busy} disabledReason="Working…" onClick={() => void remove()}>
                {phrase("Remove")}
              </Button>
            </div>
          ) : (
            <div className="ai-setup-key">
              <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={phrase("Paste your key (sk_…)")} autoComplete="off" spellCheck={false} />
              <Button type="button" size="sm" variant="secondary" disabled={!key.trim() || state.busy} disabledReason={state.busy ? "Checking with ElevenLabs…" : "Paste a key first."} onClick={() => void save()}>
                {phrase("Save")}
              </Button>
            </div>
          )}
        </Field>
      )}
      {state.text && (
        <p className={`ai-hint${state.ok ? " ai-hint--ok" : " ai-hint--warn"}`} role="status">
          {state.text}
        </p>
      )}
      {signedIn && allowOwnKey && !usage?.own_key && (
        <a className="ai-setup-link" href={ELEVEN_KEYS_URL} target="_blank" rel="noreferrer">
          {phrase("Get a key at ElevenLabs")}
        </a>
      )}
    </div>
  );
}
