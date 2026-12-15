/**
 * Team › Webhooks (#/team/webhooks, admins): send signed events to your own
 * systems when versions, releases, reviews or comments change. Add a
 * webhook (its secret shows once), send a test event, rotate the secret,
 * turn it off, and read each webhook's delivery log with the receiver's
 * answers and a Resend button (gc-server api/webhooks.rs).
 */
import { phrase } from "../../i18n";
import { Check, Plus, RefreshCw, RotateCw, Send, Trash2, Webhook as WebhookIcon } from "lucide-react";
import { type FormEvent, type Ref, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/http";
import { Badge, Button, Checkbox, confirmDialog, EmptyState, Field, friendlyError, Input, Table, toast } from "../../ui";
import { RelTime, RowSkeletons } from "../bits";
import { Copyable } from "./Admin";
import { PageHead } from "./parts";
import { deliveryState, EVENTS, eventLabel, urlProblem, type Webhook, type WebhookDelivery, type WebhookEvent, type WebhookWithSecret } from "./webhookModel";
import "./webhooks.css";

export function WebhooksPage({ orgId, headRef }: { orgId: string; headRef: Ref<HTMLHeadingElement> }) {
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ hook: Webhook; secret: string; rotated: boolean } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [pingVersion, setPingVersion] = useState(0);
  const load = useCallback(async () => {
    try {
      setHooks(await api<Webhook[]>("GET", `/orgs/${orgId}/webhooks`));
      setErr(null);
    } catch (e) {
      setErr(friendlyError(e));
      setHooks((h) => h ?? []);
    }
  }, [orgId]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      toast({ title: `Couldn't ${what}`, description: friendlyError(e), tone: "danger" });
    }
    void load();
  };
  const ping = (h: Webhook) =>
    act("send a test event", async () => {
      await api("POST", `/orgs/${orgId}/webhooks/${h.id}/ping`);
      toast({ title: "Test event sent", description: "Its delivery shows in the log in a moment." });
      setOpen(h.id);
      setPingVersion((v) => v + 1);
    });
  const rotate = async (h: Webhook) => {
    const ok = await confirmDialog({
      title: "Rotate the signing secret?",
      description: "You get a new secret now. The old one keeps signing too for 24 hours, so you can update your receiver without missing events.",
      confirmLabel: "Rotate secret",
    });
    if (ok)
      await act("rotate the secret", async () => {
        const r = await api<WebhookWithSecret>("POST", `/orgs/${orgId}/webhooks/${h.id}/rotate-secret`);
        setSecret({ hook: r.webhook, secret: r.secret, rotated: true });
      });
  };
  const toggle = (h: Webhook) =>
    act(h.active ? "turn the webhook off" : "turn the webhook on", async () => {
      await api("PATCH", `/orgs/${orgId}/webhooks/${h.id}`, { active: !h.active });
      toast({ title: h.active ? "Webhook turned off" : "Webhook turned on" });
    });
  const remove = async (h: Webhook) => {
    const ok = await confirmDialog({
      title: "Delete this webhook?",
      description: `${h.url} stops receiving events, and its delivery log is deleted.`,
      confirmLabel: "Delete webhook",
      destructive: true,
    });
    if (ok)
      await act("delete the webhook", async () => {
        await api("DELETE", `/orgs/${orgId}/webhooks/${h.id}`);
        if (open === h.id) setOpen(null);
        toast({ title: "Webhook deleted" });
      });
  };

  return (
    <>
      <PageHead
        ref={headRef}
        title={phrase("Webhooks")}
        description="Send events from this organisation's documents to your own systems: a signed JSON POST when a version is saved, a release or review changes, or someone comments."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)} disabled={adding} disabledReason="The new webhook's form is open below">
            {phrase("Add webhook")}
          </Button>
        }
      />
      {err && (
        <p className="co-error" role="alert">
          {err}
        </p>
      )}
      {adding && (
        <NewWebhook
          orgId={orgId}
          onCancel={() => setAdding(false)}
          onCreated={(r) => {
            setAdding(false);
            setSecret({ hook: r.webhook, secret: r.secret, rotated: false });
            void load();
          }}
        />
      )}
      {secret && (
        <div className="secret-box" role="status">
          <p className="ac-secret-title">
            <Check size={16} aria-hidden="true" />
            <strong>{secret.rotated ? "New signing secret. Copy it now: you won't see it again." : "Webhook added. Copy its signing secret now: you won't see it again."}</strong>
          </p>
          <Copyable value={secret.secret} what="Signing secret" />
          <p className="ad-hint">
            {phrase("Each request carries")} <code>{phrase("X-Thrivima-Signature: t=…,v1=…")}</code>: the HMAC-SHA256 of <code>t.body</code> with this secret. Check it, and that <code>t</code> is recent, before trusting the event.
            {secret.rotated ? " Until the old secret expires, requests carry two v1 values." : ""}
          </p>
          <div className="ad-actions">
            <Button variant="secondary" size="sm" icon={Check} onClick={() => setSecret(null)}>
              {phrase("Done, I copied it")}
            </Button>
          </div>
        </div>
      )}
      <section className="ad-section" aria-label={phrase("Webhooks")}>
        {hooks == null ? (
          <RowSkeletons n={2} />
        ) : hooks.length ? (
          <Table>
            <thead>
              <tr>
                <th>{phrase("Address")}</th>
                <th>{phrase("Events")}</th>
                <th>{phrase("Latest delivery")}</th>
                <th aria-label={phrase("Actions")} />
              </tr>
            </thead>
            <tbody>
              {hooks.map((h) => {
                const last = h.last_delivery
                  ? deliveryState({
                      ...h.last_delivery,
                      attempts: h.last_delivery.attempts ?? (h.last_delivery.response_status != null ? 1 : 0),
                      error: null,
                    })
                  : null;
                return (
                  <tr key={h.id} data-webhook={h.id}>
                    <td>
                      <span className="wh-url" title={h.url}>
                        {h.url}
                      </span>
                      {h.description && <span className="ad-person-email">{h.description}</span>}
                      {!h.active && (
                        <Badge size="sm" tone="neutral">
                          {phrase("Off")}
                        </Badge>
                      )}
                    </td>
                    <td className="ad-muted">{h.events.map(eventLabel).join(", ")}</td>
                    <td>
                      {last && h.last_delivery ? (
                        <span className="wh-last">
                          <Badge size="sm" tone={last.tone}>
                            {last.label}
                          </Badge>
                          <RelTime t={h.last_delivery.created_at} className="ad-muted" />
                        </span>
                      ) : (
                        <span className="ad-muted">{phrase("None yet")}</span>
                      )}
                    </td>
                    <td className="ad-cell-actions wh-actions">
                      <Button variant="ghost" size="sm" onClick={() => setOpen(open === h.id ? null : h.id)} aria-expanded={open === h.id}>
                        {open === h.id ? "Hide log" : "Delivery log"}
                      </Button>
                      <Button variant="ghost" size="sm" icon={Send} onClick={() => void ping(h)} disabled={!h.active} disabledReason="Turn the webhook on to send a test event">
                        {phrase("Test")}
                      </Button>
                      <Button variant="ghost" size="sm" icon={RotateCw} onClick={() => void rotate(h)}>
                        {phrase("Rotate secret")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void toggle(h)}>
                        {h.active ? "Turn off" : "Turn on"}
                      </Button>
                      <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Delete webhook ${h.url}`} onClick={() => void remove(h)}>
                        {phrase("Delete")}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : (
          !adding && (
            <EmptyState
              size="sm"
              icon={WebhookIcon}
              title={phrase("No webhooks yet")}
              description="Add one to tell a CI pipeline, a PLM or ERP system, or a chat channel when designs change."
              primary={{ label: "Add webhook", icon: Plus, onClick: () => setAdding(true) }}
            />
          )
        )}
      </section>
      {open && hooks?.some((h) => h.id === open) && <DeliveryLog key={open} orgId={orgId} hook={hooks.find((h) => h.id === open)!} refreshKey={pingVersion} />}
    </>
  );
}

function NewWebhook({ orgId, onCancel, onCreated }: { orgId: string; onCancel: () => void; onCreated: (r: WebhookWithSecret) => void }) {
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<Set<WebhookEvent>>(() => new Set(EVENTS.map((e) => e.id)));
  const [errors, setErrors] = useState<{ url?: string; events?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    const bad = urlProblem(url);
    if (bad) found.url = bad;
    if (!events.size) found.events = "Choose at least one event.";
    if (Object.keys(found).length) return setErrors(found);
    setBusy(true);
    setErrors({});
    try {
      onCreated(await api<WebhookWithSecret>("POST", `/orgs/${orgId}/webhooks`, { url: url.trim(), description: description.trim(), events: [...events] }));
    } catch (err) {
      const text = friendlyError(err);
      setErrors(/address|resolve|url|https?:/i.test(text) ? { url: text } : { form: text });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="admin-card ad-card" aria-label={phrase("New webhook")} onSubmit={(e) => void submit(e)} noValidate>
      <h2 className="ad-card-title">{phrase("New webhook")}</h2>
      <div className="ad-form">
        <Field label="Address" required error={errors.url} hint="Where the events are POSTed. It must be reachable from the internet.">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://ci.example.com/hooks/thrivima" autoFocus autoComplete="off" />
        </Field>
        <Field label="Description" hint="What receives it, such as Release pipeline.">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
        </Field>
        <fieldset className="ad-form-wide wh-events">
          <legend>{phrase("Events")}</legend>
          {EVENTS.map((ev) => (
            <Checkbox
              key={ev.id}
              checked={events.has(ev.id)}
              onCheckedChange={(on) =>
                setEvents((s) => {
                  const n = new Set(s);
                  if (on) n.add(ev.id);
                  else n.delete(ev.id);
                  return n;
                })
              }
              label={ev.label}
              description={ev.description}
            />
          ))}
          {errors.events && (
            <p className="co-error" role="alert">
              {errors.events}
            </p>
          )}
        </fieldset>
      </div>
      {errors.form && (
        <p className="co-error" role="alert">
          {errors.form}
        </p>
      )}
      <div className="ad-actions">
        <Button type="submit" variant="primary" icon={WebhookIcon} loading={busy}>
          {phrase("Add webhook")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {phrase("Cancel")}
        </Button>
      </div>
    </form>
  );
}

function DeliveryLog({ orgId, hook, refreshKey }: { orgId: string; hook: Webhook; refreshKey?: number }) {
  const [rows, setRows] = useState<WebhookDelivery[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [shown, setShown] = useState<WebhookDelivery | null>(null);
  const shownRef = useRef<WebhookDelivery | null>(null);
  shownRef.current = shown;
  const base = `/orgs/${orgId}/webhooks/${hook.id}`;
  const load = useCallback(async () => {
    try {
      const next = await api<WebhookDelivery[]>("GET", `${base}/deliveries?limit=50`);
      setRows(next);
      setErr(null);
      const cur = shownRef.current;
      if (cur && cur.status === "pending") {
        api<WebhookDelivery>("GET", `${base}/deliveries/${cur.id}`)
          .then((d) => setShown((s) => (s?.id === d.id ? d : s)))
          .catch(() => undefined);
      }
    } catch (e) {
      setErr(friendlyError(e));
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  const hasPending = Boolean(rows?.some((r) => r.status === "pending")) || shown?.status === "pending";
  useEffect(() => {
    if (!hasPending) return;
    // Poll only while at least one delivery is still in flight and the tab is visible.
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const t = setInterval(tick, 5000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [hasPending, load]);
  const open = async (d: WebhookDelivery) => {
    if (shown?.id === d.id) return setShown(null);
    try {
      setShown(await api<WebhookDelivery>("GET", `${base}/deliveries/${d.id}`));
    } catch (e) {
      setErr(friendlyError(e));
    }
  };
  const resend = async (d: WebhookDelivery) => {
    try {
      await api("POST", `${base}/deliveries/${d.id}/redeliver`);
      toast({ title: "Sent again", description: "The new delivery shows at the top of the log." });
      void load();
    } catch (e) {
      toast({ title: "Couldn't send it again", description: friendlyError(e), tone: "danger" });
    }
  };
  return (
    <section className="admin-card ad-card" aria-labelledby="wh-log-title">
      <div className="ad-card-head">
        <h2 className="ad-card-title" id="wh-log-title">
          {phrase("Delivery log")}
        </h2>
        <span className="ad-muted wh-url">{hook.url}</span>
        <Button variant="ghost" size="sm" icon={RefreshCw} onClick={() => void load()}>
          {phrase("Refresh")}
        </Button>
      </div>
      <p className="ad-hint">{phrase("The last 30 days. A failed delivery is tried again after 30 seconds, 2 and 10 minutes, then up to 12 hours apart, 8 times over about a day.")}</p>
      {err && (
        <p className="co-error" role="alert">
          {err}
        </p>
      )}
      {rows == null ? (
        <RowSkeletons n={3} />
      ) : rows.length ? (
        <Table>
          <thead>
            <tr>
              <th>{phrase("Event")}</th>
              <th>{phrase("Result")}</th>
              <th>{phrase("Tries")}</th>
              <th>{phrase("When")}</th>
              <th aria-label={phrase("Actions")} />
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => {
              const s = deliveryState(d);
              return (
                <tr key={d.id} data-delivery={d.id} aria-selected={shown?.id === d.id}>
                  <td>{eventLabel(d.event)}</td>
                  <td>
                    <span className="wh-last">
                      <Badge size="sm" tone={s.tone}>
                        {s.label}
                      </Badge>
                      <span className="ad-muted">{s.detail}</span>
                    </span>
                  </td>
                  <td className="num">{d.attempts}</td>
                  <td className="ad-muted">
                    <RelTime t={d.created_at} />
                    {d.status === "pending" && d.next_attempt_at && d.attempts > 0 && (
                      <>
                        {" · next "}
                        <RelTime t={d.next_attempt_at} />
                      </>
                    )}
                  </td>
                  <td className="ad-cell-actions">
                    <Button variant="ghost" size="sm" onClick={() => void open(d)} aria-expanded={shown?.id === d.id}>
                      {shown?.id === d.id ? "Hide" : "Details"}
                    </Button>
                    <Button variant="ghost" size="sm" icon={RotateCw} onClick={() => void resend(d)} disabled={!hook.active} disabledReason="Turn the webhook on to send again">
                      {phrase("Resend")}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <EmptyState size="sm" icon={Send} title={phrase("Nothing sent yet")} description="Events show here as they are delivered. Send a test event to check your receiver." />
      )}
      {shown && (
        <div className="wh-detail">
          <p className="wh-detail-title">{phrase("Request body")}</p>
          <pre className="wh-pre" tabIndex={0}>
            <code>{JSON.stringify(shown.payload, null, 2)}</code>
          </pre>
          <p className="wh-detail-title">{phrase("Answer")}{shown.duration_ms != null ? ` (${shown.duration_ms} ms)` : ""}</p>
          <pre className="wh-pre" tabIndex={0}>
            <code>{[shown.response_status != null ? `HTTP ${shown.response_status}` : null, shown.error, shown.response_body].filter(Boolean).join("\n\n") || "No answer yet"}</code>
          </pre>
        </div>
      )}
    </section>
  );
}
