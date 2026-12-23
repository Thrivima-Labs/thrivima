/**
 * Whether a request goes on Thrivima's keys and costs coins, or on a key of the person's own. The home and a design
 * must never disagree about it, so both ask here; small, because the home's first load has it.
 */
import { type AiSettings, isGemini, loadAiSettings, serverLends } from "./settings";
import { loadVoiceSettings } from "./voice/voiceSettings";

/**
 * The text model's settings as sent: a Gemini model without a key of its own takes the Gemini key from the voice
 * settings (one key for talking, typing and images); with none, the request goes on the server's.
 */
export const withGeminiKey = (s: AiSettings): AiSettings => (isGemini(s) && !s.apiKey.trim() ? { ...s, apiKey: loadVoiceSettings().apiKey.trim() } : s);

/** Whether these settings, as sent, run on the server's own key (what httpModel does when the browser has none). */
export const onServerKey = (s: AiSettings): boolean => serverLends(s) && !s.apiKey.trim() && !s.keyOnServer;

export const paysCoins = (s: AiSettings = loadAiSettings()): boolean => onServerKey(withGeminiKey(s));
