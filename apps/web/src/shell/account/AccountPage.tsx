/**
 * Account settings: Plan & billing (#/account/billing, billing/PlanSettings),
 * Sign-in security (#/account/security, two-step verification in
 * SecuritySettings), Support tickets (#/account/support, SupportSettings) and Personal access tokens (#/account/tokens, F35), the latter modelled
 * on GitHub's token page: name a token and pick its expiry, see
 * its secret once with a Copy button, list tokens with when they were made,
 * last used and expire, and revoke one after a confirmation. Below, "Connect
 * an AI agent" gives this server's MCP endpoint and the setup for each client
 * in MCP_CLIENTS (tokens.ts), hosted or local (R7-H), filled in
 * with this server and the token just made. The page draws the signed-in
 * header itself, like Team.
 */
import { cloud } from "../../cloud/registry";
import { phrase } from "../../i18n";
import { Bot, Check, ChevronLeft, Copy, KeyRound, Link2, Plus, Settings2, ShieldCheck, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/http";
import type { Me } from "../../api/types";
import { RelTime, RowSkeletons } from "../../collab/bits";
import { copyText } from "../../collab/copy";
import { PageHead } from "../../collab/admin/parts";
import {
  Avatar,
  Badge,
  Button,
  type Command,
  confirmDialog,
  EmptyState,
  Field,
  friendlyError,
  IconButton,
  Input,
  runCommand,
  Segmented,
  Select,
  Table,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  Tooltip,
  useCommands,
  usePhone,
  useSimpleView,
} from "../../ui";
import { AppHeader } from "../AppHeader";
import type { AppPrefs } from "../prefs";
import { ServerHeader } from "../server/ServerHeader";
import { AccountHub } from "./AccountHub";
import { SecuritySettings } from "./SecuritySettings";
import { SECURITY_ROUTE } from "./twoFactor";
import {
  claudeApiSnippet,
  type CreatedToken,
  daysOf,
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  expiryHint,
  isLocalOnly,
  MCP_CLIENTS,
  MCP_PACKAGE,
  type McpClient,
  mcpEndpoint,
  type McpMode,
  mcpSetup,
  suggestName,
  type TokenInfo,
  tokenName,
  tokenState,
  TOKENS_ROUTE,
} from "./tokens";
import "./account.css";

export function AccountPage({ me, go, prefs, onSignOut, section, sub }: { me: Me; go: (p: string) => void; prefs: AppPrefs; onSignOut: () => void; section?: string; sub?: string }) {
  const headRef = useRef<HTMLHeadingElement>(null);
  const cloudTabs = cloud.accountTabs ?? [];
  const activeCloudTab = cloudTabs.find((t) => t.id === section);
  const security = section === "security";
  const phone = usePhone();
  // A phone opens on the list of settings, each a page of its own; on a desktop the list stands beside the page.
  const simple = useSimpleView();
  const hub = phone && !section;
  const tokens = !hub && !security && !activeCloudTab;
  const activeSection = activeCloudTab ? activeCloudTab.id : security ? "security" : "tokens";
  useEffect(() => headRef.current?.focus(), [section, sub]);
  const [tabVisible, setTabVisible] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let live = true;
    for (const tab of cloudTabs) {
      if (!tab.checkVisible) continue;
      tab.checkVisible(me.user.id).then(
        (ok) => live && setTabVisible((prev) => ({ ...prev, [tab.id]: ok })),
        () => live && setTabVisible((prev) => ({ ...prev, [tab.id]: false })),
      );
    }
    return () => {
      live = false;
    };
    // cloudTabs is static for the lifetime of the build.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.user.id]);

  const tabsAt = (placement: "top" | "bottom") =>
    cloudTabs.filter((t) => (t.placement ?? "bottom") === placement).filter((t) => !t.checkVisible || tabVisible[t.id] || activeCloudTab?.id === t.id);
  const renderCloudNav = (placement: "top" | "bottom") =>
    tabsAt(placement).map((t) => {
        const current = activeCloudTab?.id === t.id;
        return (
          <li key={t.id}>
            <a href={`#/${t.route}`} className={`ad-nav-link${current ? " is-current" : ""}`} aria-current={current ? "page" : undefined}>
              <t.icon size={16} aria-hidden="true" />
              <span className="ad-nav-label">{phrase(t.label)}</span>
            </a>
          </li>
        );
      });

  if (hub) {
    return (
      <div className="dashboard sh-dashboard ad-page">
        <ServerHeader me={me} current="account" go={go} prefs={prefs} onSignOut={onSignOut} />
        <AccountHub me={me} go={go} onSignOut={onSignOut} top={tabsAt("top")} bottom={tabsAt("bottom")} />
      </div>
    );
  }

  const here = activeCloudTab?.label ?? (security ? "Sign-in security" : "Personal access tokens");
  return (
    <div className="dashboard sh-dashboard ad-page">
      {simple ? (
        // The simple view's Back goes one step up, to the list this page was opened from.
        <AppHeader
          start={
            <span className="sh-simple-doc">
              <a className="sh-simple-back" href="#/account" aria-label={phrase("Account")}>
                <ChevronLeft size={24} aria-hidden="true" />
              </a>
              <span className="sh-simple-name">
                <span>{phrase(here)}</span>
              </span>
            </span>
          }
          end={null}
          coins
          simple={{ account: { ...me.user, signOut: onSignOut } }}
        />
      ) : (
        <ServerHeader me={me} current="account" go={go} prefs={prefs} onSignOut={onSignOut} />
      )}
      <div className={simple ? "ad-body is-simple" : "ad-body"}>
        {simple ? null : phone ? (
          <a className="ac-up" href="#/account">
            <ChevronLeft size={20} aria-hidden="true" />
            {phrase("Account")}
          </a>
        ) : (
        <nav className="ad-nav" aria-label={phrase("Account settings")}>
          <div className="ad-nav-org">
            <Avatar name={me.user.name} size={32} />
            <span className="ad-nav-org-text">
              <span className="ad-nav-org-name">{me.user.name}</span>
              <span className="ad-nav-org-meta ac-ellipsis" title={me.user.email}>
                {me.user.email}
              </span>
            </span>
          </div>
          <ul className="ad-nav-list">
            {renderCloudNav("top")}
            <li>
              <a href={`#/${SECURITY_ROUTE}`} className={`ad-nav-link${security ? " is-current" : ""}`} aria-current={security ? "page" : undefined}>
                <ShieldCheck size={16} aria-hidden="true" />
                <span className="ad-nav-label">{phrase("Sign-in security")}</span>
              </a>
            </li>
            <li>
              <a href={`#/${TOKENS_ROUTE}`} className={`ad-nav-link${tokens ? " is-current" : ""}`} aria-current={tokens ? "page" : undefined}>
                <KeyRound size={16} aria-hidden="true" />
                <span className="ad-nav-label">{phrase("Personal access tokens")}</span>
              </a>
            </li>
            {renderCloudNav("bottom")}
            <li>
              <button type="button" className="ad-nav-link ac-nav-button" onClick={() => void runCommand("app.preferences")}>
                <Settings2 size={16} aria-hidden="true" />
                <span className="ad-nav-label">{phrase("Preferences…")}</span>
              </button>
            </li>
          </ul>
        </nav>
        )}
        <main className="ad-main dash-main" data-section={activeSection}>
          {activeCloudTab ? (
            <Suspense fallback={<RowSkeletons n={3} />}>
              <activeCloudTab.Component headRef={headRef} sub={sub} />
            </Suspense>
          ) : security ? (
            <SecuritySettings headRef={headRef} email={me.user.email} />
          ) : (
            <TokensSettings headRef={headRef} />
          )}
        </main>
      </div>
    </div>
  );
}

function TokensSettings({ headRef }: { headRef: React.Ref<HTMLHeadingElement> }) {
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  // R7-H: whether this server's hosted MCP endpoint is on (/api/health); null until known.
  const [mcpOn, setMcpOn] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ mcp?: boolean }>("GET", "/health")
      .then((h) => setMcpOn(h.mcp !== false))
      .catch(() => setMcpOn(null));
  }, []);

  const load = useCallback(async () => {
    try {
      setTokens(await api<TokenInfo[]>("GET", "/auth/tokens"));
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
      setTokens((t) => t ?? []);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const revoke = useCallback(
    async (t: TokenInfo) => {
      const name = tokenName(t);
      const ok = await confirmDialog({
        title: `Revoke ${name}?`,
        description: "Anything that uses this token (scripts, the Python SDK, AI agents) loses access at once. This can't be undone; make a new token to reconnect.",
        confirmLabel: "Revoke token",
        destructive: true,
      });
      if (!ok) return;
      try {
        await api("DELETE", `/auth/tokens/${encodeURIComponent(t.id)}`);
        toast({ title: `Revoked ${name}` });
        if (created?.token.id === t.id) setCreated(null);
      } catch (e) {
        toast({
          title: "Couldn't revoke the token",
          description: friendlyError(e),
          tone: "danger",
        });
      }
      void load();
    },
    [created, load],
  );

  const commands = useMemo(
    (): Command[] => [
      {
        id: "account.tokens.new",
        label: "New personal access token",
        group: "settings",
        icon: KeyRound,
        keywords: ["api", "token", "pat", "mcp", "agent", "claude", "sdk"],
        description: "Make a token for scripts, the Python SDK or an AI agent; its secret is shown once.",
        run: () => setFormOpen(true),
      },
      {
        id: "account.mcp.copy-endpoint",
        label: "Copy MCP endpoint URL",
        group: "settings",
        icon: Link2,
        keywords: ["mcp", "remote", "agent", "claude", "cursor", "url", "endpoint", "streamable http"],
        description: "Copy this server's MCP endpoint (/api/mcp) for clients that connect over HTTP with a personal access token.",
        enabled: () => mcpOn !== false,
        disabledReason: () => (mcpOn === false ? "The hosted MCP endpoint is turned off on this server" : null),
        run: () => void copyText(mcpEndpoint(location.origin), "MCP endpoint URL"),
      },
    ],
    [mcpOn],
  );
  useCommands("document", commands, [mcpOn]);

  const newButton = (
    <Button variant="primary" icon={Plus} onClick={() => setFormOpen(true)} disabled={formOpen} disabledReason="The new token's form is open below">
      {phrase("New token")}
    </Button>
  );

  return (
    <>
      <PageHead
        ref={headRef}
        title={phrase("Personal access tokens")}
        description="Tokens let scripts, the Python SDK and AI agents use the Thrivima API as you. Anyone with a token can do what you can, so keep it secret and revoke the ones you no longer use."
        actions={newButton}
      />
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      {formOpen && (
        <NewTokenForm
          existing={tokens ?? []}
          onCancel={() => setFormOpen(false)}
          onCreated={(c) => {
            setCreated(c);
            setFormOpen(false);
            void load();
          }}
        />
      )}
      {created && <SecretBox created={created} onDone={() => setCreated(null)} />}
      {(tokens == null || tokens.length > 0 || !formOpen) && (
        <section className="ad-section" aria-label={phrase("Your tokens")}>
          {tokens == null ? (
            <RowSkeletons n={3} />
          ) : tokens.length ? (
            <Table className="ac-tokens">
              <thead>
                <tr>
                  <th>{phrase("Name")}</th>
                  <th>{phrase("Created")}</th>
                  <th>{phrase("Last used")}</th>
                  <th>{phrase("Expires")}</th>
                  <th aria-label={phrase("Actions")} />
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => {
                  const state = tokenState(t);
                  return (
                    <tr key={t.id} data-token={t.id}>
                      <td>
                        <span className="ac-token-name">
                          <KeyRound size={14} aria-hidden="true" />
                          <span>{tokenName(t)}</span>
                          {created?.token.id === t.id && (
                            <Badge size="sm" tone="success">
                              {phrase("New")}
                            </Badge>
                          )}
                        </span>
                      </td>
                      <td className="ad-muted">
                        <RelTime t={t.created_at} />
                      </td>
                      <td className="ad-muted">{t.last_used_at ? <RelTime t={t.last_used_at} /> : "Never used"}</td>
                      <td>
                        {state.tone === "neutral" ? (
                          <span className="ad-muted" title={state.title}>
                            {state.label}
                          </span>
                        ) : (
                          <Tooltip content={state.title ?? state.label}>
                            <Badge size="sm" tone={state.tone}>
                              {state.label}
                            </Badge>
                          </Tooltip>
                        )}
                      </td>
                      <td className="ad-cell-actions">
                        <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Revoke ${tokenName(t)}`} onClick={() => void revoke(t)}>
                          {phrase("Revoke")}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              size="sm"
              icon={KeyRound}
              title={phrase("No personal access tokens yet")}
              description="Make one to use the API, the Python SDK or an AI agent such as Claude Code."
              primary={{
                label: "New token",
                icon: Plus,
                onClick: () => setFormOpen(true),
              }}
            />
          )}
        </section>
      )}
      <ConnectAgent token={created} mcpOn={mcpOn} />
    </>
  );
}

function NewTokenForm({ existing, onCancel, onCreated }: { existing: readonly TokenInfo[]; onCancel: () => void; onCreated: (c: CreatedToken) => void }) {
  const [name, setName] = useState(() => suggestName(existing));
  const [expiry, setExpiry] = useState(DEFAULT_EXPIRY);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const days = daysOf(expiry);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) {
      setNameError("Name the token after what uses it.");
      return;
    }
    setBusy(true);
    try {
      const c = await api<CreatedToken>("POST", "/auth/tokens", days == null ? { name: n } : { name: n, expires_in_days: days });
      onCreated(c);
    } catch (err) {
      setFormError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="admin-card ad-card ac-new"
      aria-label={phrase("New personal access token")}
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <h2 className="ad-card-title">{phrase("New token")}</h2>
      <div className="ad-form">
        <Field label="Name" required hint="What the token is for, such as Claude Code on my laptop." error={nameError ?? undefined}>
          <Input
            id="ac-token-name"
            value={name}
            maxLength={100}
            autoFocus
            autoComplete="off"
            onChange={(e) => {
              setName(e.target.value);
              setNameError(null);
            }}
          />
        </Field>
        <Field label="Expiration" hint={expiryHint(days)} htmlFor="ac-token-expiry">
          <Select
            id="ac-token-expiry"
            value={expiry}
            onValueChange={setExpiry}
            options={EXPIRY_OPTIONS.map((o) => ({
              value: o.value,
              label: o.label,
            }))}
          />
        </Field>
      </div>
      {formError && (
        <p className="co-error" role="alert">
          {formError}
        </p>
      )}
      <div className="ad-actions">
        <Button type="submit" variant="primary" icon={KeyRound} loading={busy}>
          {phrase("Create token")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {phrase("Cancel")}
        </Button>
      </div>
    </form>
  );
}

/** The new token's secret, once: copy it now (GitHub's "Make sure to copy your token now"). */
function SecretBox({ created, onDone }: { created: CreatedToken; onDone: () => void }) {
  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => copyRef.current?.focus(), [created.secret]);
  return (
    <div className="secret-box ac-secret" role="status">
      <p className="ac-secret-title">
        <Check size={16} aria-hidden="true" />
        <strong>{tokenName(created.token)} is ready. Copy it now: you won't see it again.</strong>
      </p>
      <div className="ad-copy">
        <code className="copyable" data-secret>
          {created.secret}
        </code>
        <IconButton ref={copyRef} label="Copy token" icon={Copy} size={28} onClick={() => void copyText(created.secret, "Token")} />
      </div>
      <p className="ad-hint">{phrase("If you lose it, revoke it and make a new one. Connect an AI agent below: its setup now has this token filled in.")}</p>
      <div className="ad-actions">
        <Button variant="secondary" size="sm" icon={Check} onClick={onDone}>
          {phrase("Done, I copied it")}
        </Button>
      </div>
    </div>
  );
}

/**
 * R7-H: connect an MCP client, ready to paste (docs/mcp.md). Hosted: this server's /api/mcp with the token as a
 * Bearer header, nothing to install (Claude Code, Cursor, the Claude API, any Streamable HTTP client). Local: the
 * MCP server on the user's computer with npx (Claude Desktop runs local servers). Modelled on GitHub's and
 * Linear's MCP setup pages: the endpoint first with a Copy button, then a tab per client.
 */
function ConnectAgent({ token, mcpOn }: { token: CreatedToken | null; mcpOn: boolean | null }) {
  const [client, setClient] = useState<McpClient>("code");
  const [chosen, setMode] = useState<McpMode>("hosted");
  const target = { origin: location.origin, token: token?.secret ?? null };
  const endpoint = mcpEndpoint(location.origin);
  const offReason = "This server's administrator turned the hosted MCP endpoint off (gc-server --disable-mcp); use Local.";
  // Claude Desktop runs local servers from its config file (its remote connectors sign in with OAuth, not a token).
  const localOnly = isLocalOnly(client);
  const mode: McpMode = mcpOn === false || localOnly ? "local" : chosen;
  const snippet = { text: mcpSetup(client, target, mode), ...clientCopy(client, mode) };
  return (
    <section className="admin-card ad-card ac-agent" aria-labelledby="ac-agent-title">
      <div className="ad-card-head">
        <Bot size={18} aria-hidden="true" />
        <h2 className="ad-card-title" id="ac-agent-title">
          {phrase("Connect an AI agent")}
        </h2>
        {token ? (
          <Badge size="sm" tone="success" icon={Check}>
            {phrase("Uses")} {tokenName(token.token)}
          </Badge>
        ) : (
          <Badge size="sm">{phrase("Needs a token")}</Badge>
        )}
      </div>
      <p className="ad-hint">
        {phrase("Thrivima's MCP server lets Claude Code, Claude Desktop, Cursor, Gemini CLI, Antigravity and other MCP clients build and change models in your documents, with your access.")}{" "}
        {token ? "The setup below has your new token in it: keep it private." : "Make a token above and it is filled in below."}
      </p>
      <div className="ac-endpoint">
        <span className="ac-endpoint-label" id="ac-endpoint-label">
          {phrase("MCP endpoint")}
        </span>
        {mcpOn === false ? (
          <Badge size="sm" tone="warning" title={offReason}>
            {phrase("Off on this server")}
          </Badge>
        ) : (
          <div className="ac-snippet ac-endpoint-url">
            <code className="ac-code ac-code-line" aria-labelledby="ac-endpoint-label" tabIndex={0}>
              {endpoint}
            </code>
            <IconButton className="ac-copy" label="Copy MCP endpoint URL" icon={Copy} size={28} onClick={() => void copyText(endpoint, "MCP endpoint URL")} />
          </div>
        )}
      </div>
      <Tabs value={client} onValueChange={(v) => setClient(v as McpClient)}>
        <div className="ac-agent-bar">
          <TabsList size="sm" aria-label={phrase("MCP client")}>
            {MCP_CLIENTS.map((c) => (
              <TabsTrigger key={c.id} value={c.id}>
                {c.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <Segmented
            size={28}
            aria-label={phrase("How the client connects")}
            value={mode}
            onValueChange={(v) => setMode(v as McpMode)}
            options={[
              { value: "hosted", label: "Hosted", disabled: mcpOn === false || localOnly },
              { value: "local", label: "Local (npx)" },
            ]}
          />
        </div>
        {MCP_CLIENTS.map(({ id: c }) => (
          <TabsContent key={c} value={c} className="ac-client">
            <p className="ad-hint">{snippet.hint}</p>
            <Snippet text={snippet.text} what={snippet.what} label={snippet.label} />
            {c === "other" && mode === "hosted" && (
              <>
                <p className="ad-hint">The Claude API's MCP connector (beta <code>{phrase("mcp-client-2025-11-20")}</code>; the server must be reachable from the internet):</p>
                <Snippet text={claudeApiSnippet(target)} what="Request fields" label="Claude API MCP connector fields" />
              </>
            )}
          </TabsContent>
        ))}
      </Tabs>
      <p className="ad-hint">
        {mode === "hosted"
          ? "Hosted: nothing to install; the server runs the tools for you, with this token's access. Revoking the token disconnects the client at once."
          : client === "desktop"
            ? `Claude Desktop runs the MCP server on your computer with npx (Node.js 20.10 or later), from the ${MCP_PACKAGE} package: its remote connectors sign in with OAuth, which Thrivima does not offer yet, so Hosted is not available for it.`
            : mcpOn === false
              ? `${offReason.replace("; use Local.", ".")} Local runs the MCP server on your computer with npx (Node.js 20.10 or later).`
              : `Local: the MCP server runs on your computer with npx (Node.js 20.10 or later) and can read and write files there (imports, exports).`}
      </p>
    </section>
  );
}

const assertNever = (x: never): never => {
  throw new Error(`Unknown MCP client: ${String(x)}`);
};

/** What a client's setup is called and where it goes; the text itself is `mcpSetup`. */
function clientCopy(client: McpClient, mode: McpMode): { what: string; label: string; hint: ReactNode } {
  switch (client) {
    case "code":
      return { what: "Command", label: "Claude Code command", hint: <>Run this in a terminal (add <code>--scope user</code> to have it in every project):</> };
    case "desktop":
      return { what: "Configuration", label: "Claude Desktop configuration", hint: <>{phrase("Put this in")} <code>claude_desktop_config.json</code> (Claude Desktop › Settings › Developer › Edit Config), then restart Claude Desktop. It runs the MCP server on your computer.</> };
    case "cursor":
      return { what: "Configuration", label: "Cursor configuration", hint: <>{phrase("Put this in")} <code>~/.cursor/mcp.json</code> (or <code>.cursor/mcp.json</code> in a project):</> };
    case "gemini":
      return {
        what: "Command",
        label: "Gemini CLI command",
        hint: (
          <>
            {phrase("Run this in a project folder Gemini CLI trusts: it writes")} <code>.gemini/settings.json</code> there (add <code>-s user</code> to write <code>~/.gemini/settings.json</code> and have it in every project):
          </>
        ),
      };
    case "antigravity":
      return {
        what: "Configuration",
        label: "Antigravity configuration",
        hint: (
          <>
            {phrase("Put this in Antigravity's")} <code>mcp_config.json</code>: Customizations › Installed › MCP Servers › Copy Config File Path gives the file (Manage MCP Servers › View raw config in older versions). In the Antigravity CLI, <code>/mcp</code> manages servers.
          </>
        ),
      };
    case "other":
      return { what: "Setup", label: "MCP client setup", hint: mode === "hosted" ? <>{phrase("Any client that speaks MCP over Streamable HTTP:")}</> : <>{phrase("Any client that starts MCP servers as a command (stdio):")}</> };
    default:
      return assertNever(client);
  }
}

function Snippet({ text, what, label }: { text: string; what: string; label: string }) {
  return (
    <div className="ac-snippet">
      <pre className="ac-code" aria-label={label} tabIndex={0}>
        <code>{text}</code>
      </pre>
      <IconButton className="ac-copy" label={`Copy ${what.toLowerCase()}`} icon={Copy} size={28} onClick={() => void copyText(text, what)} />
    </div>
  );
}
