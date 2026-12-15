/**
 * The API-key part of the Assistant's settings. Signed in to a Thrivima server, the key is saved to the
 * account (keyVault.ts) and shown only as its last four characters and fingerprint; otherwise the key
 * field writes to this browser as before.
 */
import { phrase } from "../i18n";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Button } from "../ui/components/Button";
import { Field } from "../ui/components/Field";
import { Input } from "../ui/components/Input";
import {
  describeKey,
  KEY_FIELD_INITIAL,
  keyFieldReducer,
  loadServerKeys,
  removeSavedKey,
  saveKeyToAccount,
  savedKeyFor,
  testSavedKey,
  updateSavedKeyWorkspace,
  type AiKeyMeta,
  type AiPolicy,
  type KeyFieldState,
  type ServerKeys,
} from "./keyVault";
import { isAnthropic, type AiSettings } from "./settings";
import { importDocument } from "../import/bus";

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "The server did not answer.");
const WORKSPACE_HINT = "Optional. Needed when the key is not scoped to a workspace: the workspace's ID from the Anthropic Console (Settings → Workspaces).";

export function KeyField({ value, onChange, keyHint }: { value: AiSettings; onChange: (s: AiSettings) => void; keyHint: string }) {
  // undefined: still asking the server; null: no server session, so the key stays in this browser.
  const [server, setServer] = useState<ServerKeys | null | undefined>(undefined);
  const [st, dispatch] = useReducer(keyFieldReducer, KEY_FIELD_INITIAL);
  useEffect(() => {
    // A local document has no server to keep keys: nothing to ask.
    if (!importDocument()?.docId) {
      setServer(null);
      return;
    }
    let live = true;
    loadServerKeys().then((s) => live && setServer(s), () => live && setServer(null));
    return () => {
      live = false;
    };
  }, []);
  const saved = server ? savedKeyFor(server.keys, value) : null;
  const anthropic = isAnthropic(value);
  // `keyOnServer` follows the account: a key saved on another device turns it on, a removed one off.
  // Hydrate a saved Anthropic workspace ID once per saved key id so clearing the field is never overwritten.
  const wantOnServer = !!saved?.sameHost;
  const savedKeyId = saved?.sameHost ? saved.key.id : null;
  const savedWorkspace = saved?.sameHost ? saved.key.workspace_id : undefined;
  const hydratedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!server) return;
    const needKeyFlag = !!value.keyOnServer !== wantOnServer;
    const shouldHydrate = !!savedKeyId && hydratedKeyRef.current !== savedKeyId;
    if (shouldHydrate) hydratedKeyRef.current = savedKeyId;
    const needWorkspace = shouldHydrate && !!savedWorkspace && !value.workspaceId?.trim();
    if (needKeyFlag || needWorkspace) {
      onChange({
        ...value,
        keyOnServer: wantOnServer,
        ...(needWorkspace ? { workspaceId: savedWorkspace } : {}),
      });
    }
  }, [server, wantOnServer, savedKeyId, savedWorkspace, value, onChange]);

  const withKeys = useCallback((f: (keys: AiKeyMeta[]) => AiKeyMeta[]) => setServer((s) => (s ? { ...s, keys: f(s.keys) } : s)), []);
  const save = useCallback(async (apiKey: string) => {
    dispatch({ type: "busy" });
    try {
      const { meta, settings } = await saveKeyToAccount(value, apiKey);
      withKeys((keys) => [meta, ...keys.filter((k) => !(k.provider === meta.provider && k.label === meta.label))]);
      dispatch({ type: "saved", meta });
      onChange(settings);
    } catch (e) {
      dispatch({ type: "failed", text: errorText(e) });
    }
  }, [value, onChange, withKeys]);
  const saveWorkspace = useCallback(async (id: string) => {
    dispatch({ type: "busy" });
    try {
      const meta = await updateSavedKeyWorkspace(id, value.workspaceId);
      withKeys((keys) => keys.map((k) => (k.id === meta.id ? meta : k)));
      dispatch({ type: "workspaceSaved", workspaceId: meta.workspace_id });
      onChange({ ...value, workspaceId: meta.workspace_id ?? "" });
    } catch (e) {
      dispatch({ type: "failed", text: errorText(e) });
    }
  }, [value, onChange, withKeys]);
  const remove = useCallback(async (id: string) => {
    dispatch({ type: "busy" });
    try {
      await removeSavedKey(id);
      withKeys((keys) => keys.filter((k) => k.id !== id));
      dispatch({ type: "removed" });
      onChange({ ...value, keyOnServer: false });
    } catch (e) {
      dispatch({ type: "failed", text: errorText(e) });
    }
  }, [value, onChange, withKeys]);
  const test = useCallback(async (id: string) => {
    dispatch({ type: "busy" });
    try {
      const r = await testSavedKey(id, value.workspaceId);
      // The host's own words on success too: OpenRouter's say how much credit the key has left.
      dispatch({ type: "tested", ok: r.ok, text: r.ok ? r.message || "The key works." : `The host refused it${r.status ? ` (${r.status})` : ""}: ${r.message}` });
    } catch (e) {
      dispatch({ type: "failed", text: errorText(e) });
    }
  }, [value.workspaceId]);

  if (!server) {
    return (
      <>
        <p className="ai-hint">{phrase("The API key is kept only in this browser and sent with each request to your model host.")}</p>
        <Field label="API key" hint={keyHint}>
          <Input type="password" value={value.apiKey} onChange={(e) => onChange({ ...value, apiKey: e.target.value })} autoComplete="off" />
        </Field>
        {anthropic && (
          <Field label="Workspace ID" hint={WORKSPACE_HINT}>
            <Input value={value.workspaceId ?? ""} onChange={(e) => onChange({ ...value, workspaceId: e.target.value })} placeholder={phrase("wrkspc_…")} autoComplete="off" spellCheck={false} />
          </Field>
        )}
      </>
    );
  }
  return (
    <SavedKeyView
      saved={saved}
      state={st}
      policy={server.policy}
      browserKey={!!value.apiKey.trim()}
      keyHint={keyHint}
      anthropic={anthropic}
      workspaceId={value.workspaceId ?? ""}
      onWorkspaceId={(workspaceId) => onChange({ ...value, workspaceId })}
      onSaveWorkspace={(id) => void saveWorkspace(id)}
      onType={(draft) => dispatch({ type: "type", draft })}
      onSave={() => void save(st.draft)}
      onMove={() => void save(value.apiKey)}
      onTest={(id) => void test(id)}
      onRemove={(id) => void remove(id)}
    />
  );
}

export interface SavedKeyViewProps {
  saved: { key: AiKeyMeta; sameHost: boolean } | null;
  state: KeyFieldState;
  policy: AiPolicy;
  /** A key from before is still kept in this browser (it is used ahead of the saved one). */
  browserKey: boolean;
  keyHint: string;
  anthropic?: boolean;
  workspaceId?: string;
  onWorkspaceId?: (ws: string) => void;
  onSaveWorkspace?: (id: string) => void;
  onType: (draft: string) => void;
  onSave: () => void;
  onMove: () => void;
  onTest: (id: string) => void;
  onRemove: (id: string) => void;
}

/** Signed-in key settings. Renders the typed draft only while it is being typed: never a saved key. */
export function SavedKeyView({ saved, state, policy, browserKey, keyHint, anthropic, workspaceId = "", onWorkspaceId, onSaveWorkspace, onType, onSave, onMove, onTest, onRemove }: SavedKeyViewProps) {
  const off = !policy.byok_enabled;
  const workspaceDirty = !!anthropic && !!saved?.sameHost && workspaceId.trim() !== (saved.key.workspace_id ?? "");
  return (
    <div className="ai-saved-key" data-key-mode="account">
      <p className="ai-hint">
        Saved keys are encrypted on the Thrivima server and work on all your devices; once saved, only the last four characters show. If
        the server loses its encryption key, saved keys can't be recovered and you enter them again.
      </p>
      {off && (
        <p className="ai-hint ai-hint--warn" role="alert">
          {policy.disabled_by ?? "Your organization"} has turned off using your own AI keys. Saved keys are kept but not used.
        </p>
      )}
      {saved && (
        <div className="ai-saved-key-row" data-saved-key={saved.key.id}>
          <span>
            {phrase("Saved key:")} <code>{describeKey(saved.key)}</code>
            {saved.key.workspace_id && <> · workspace <code>{saved.key.workspace_id}</code></>}
            {!saved.sameHost && <> (saved for {saved.key.base_url}; it is only sent there, so save a key for this host)</>}
          </span>
          <span className="ai-saved-key-actions">
            <Button type="button" size="sm" variant="secondary" onClick={() => onTest(saved.key.id)} disabled={state.busy || off} disabledReason={off ? "Turned off by your organization." : "Working…"}>
              {phrase("Test")}
            </Button>
            <Button type="button" size="sm" variant="danger-subtle" onClick={() => onRemove(saved.key.id)} disabled={state.busy} disabledReason="Working…">
              {phrase("Remove")}
            </Button>
          </span>
        </div>
      )}
      <Field label={saved ? "Replace the saved key" : "API key"} hint={keyHint}>
        <Input
          type="password"
          value={state.draft}
          onChange={(e) => onType(e.target.value)}
          placeholder={saved ? "Paste a new key to replace it" : "Paste your key"}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      {anthropic && onWorkspaceId && (
        <Field label="Workspace ID" hint={WORKSPACE_HINT}>
          <Input
            value={workspaceId}
            onChange={(e) => onWorkspaceId(e.target.value)}
            placeholder={phrase("wrkspc_…")}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
      )}
      <div className="ai-settings-actions">
        <Button
          type="button"
          size="sm"
          variant={state.draft.trim() ? "primary" : "secondary"}
          onClick={onSave}
          disabled={!state.draft.trim() || state.busy || off}
          disabledReason={off ? "Turned off by your organization." : state.busy ? "Working…" : "Paste a key first."}
        >
          {phrase("Save to my account")}
        </Button>
        {workspaceDirty && saved && onSaveWorkspace && !state.draft.trim() && (
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={() => onSaveWorkspace(saved.key.id)}
            disabled={state.busy || off}
            disabledReason={off ? "Turned off by your organization." : "Working…"}
          >
            {phrase("Save workspace ID")}
          </Button>
        )}
      </div>
      {state.draft.trim() && !state.busy && (
        <p className="ai-hint ai-hint--warn" role="status">{phrase("Not saved yet: press Save to my account to use this key.")}</p>
      )}
      {browserKey && (
        <p className="ai-hint">
          {phrase("A key from before is still kept in this browser and is used ahead of a saved one.")}{" "}
          <Button type="button" size="sm" variant="ghost" onClick={onMove} disabled={state.busy || off} disabledReason={off ? "Turned off by your organization." : "Working…"}>
            {phrase("Move it to my account")}
          </Button>
        </p>
      )}
      {state.message && (
        <p className={`ai-hint${state.message.tone === "error" ? " ai-hint--warn" : ""}`} role="status">
          {state.message.text}
        </p>
      )}
    </div>
  );
}
