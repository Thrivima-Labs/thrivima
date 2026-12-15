/**
 * A new release (plan 4.10 task 10, CO-11), in two steps:
 *
 * 1. **Choose**: the version to pin (or "the current state", which saves a
 *    version first), then the candidate table: every tab that can be
 *    released, and a Component's parts on request, each with its part
 *    number (from its last revision), its current and next revision, and
 *    what is wrong with it ("GC-1 is used twice"), plus approvers.
 * 2. **Confirm**: what becomes immutable, who is asked, and when it is
 *    released. Releasing cannot be undone (only made obsolete later), so
 *    this is a modal with an explicit last step (plan section 6.5).
 */
import { phrase } from "../i18n";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX, Factory, Lock, Milestone, Stamp, TriangleAlert } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import type { Me, Version } from "../api/types";
import { type Document, orderedTabs } from "../doc/types";
import { serverRegen } from "../partstudio/serverRegen";
import { Badge, Button, Checkbox, Dialog, Field, friendlyError, IconButton, Input, plural, Select, Spinner, Textarea, toast, Toggle } from "../ui";
import { openDfmPanel } from "../partstudio/dfm/open";
import { dfmGateMode } from "@graphicad/ai-core/src/dfm";
import { elementKindIcon } from "../ui/icons/cad/core";
import { changed } from "./bus";
import { copyText, itemLink } from "./commands";
import { cx } from "./cx";
import { type Candidate, checkRows, defaultPartNumber, itemKey, pastOf, type Pick, type RevisionEntry } from "./releaseModel";

interface AclEntry { principal_type: string; principal_id: string; principal_name: string; role: string }
interface Created { id: string; title: string; state: string; dfm?: { errors: number; warnings: number; waived: number; report?: { hash: string; name: string } } }
/** R7-I: a Component's manufacturability for the release gate, checked when the release is reviewed. */
type DfmGate = { tab: string; name: string; mode: "warn" | "block"; counts?: { errors: number; warnings: number; waived: number }; error?: string };


const NEW = "__new";

export interface NewReleaseProps {
  docId: string;
  /** The open branch's document: its tabs when releasing the current state. */
  doc: Document;
  me: Me;
  branch: string;
  initialVersion?: string;
  onClose: () => void;
  onCreated: (release: Created) => void;
  /** Opens Versions & history. */
  onOpenVersions?: () => void;
}

type Parts = Record<string, Candidate[] | "loading" | { error: string }>;

export function NewRelease({ docId, doc, me, branch, initialVersion, onClose, onCreated }: NewReleaseProps) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [history, setHistory] = useState<RevisionEntry[]>([]);
  const [people, setPeople] = useState<AclEntry[] | null>(null);
  const [versionId, setVersionId] = useState(NEW);
  const [versionName, setVersionName] = useState("");
  const [versionDoc, setVersionDoc] = useState<Document | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [approvers, setApprovers] = useState<Set<string>>(new Set());
  const [autoRelease, setAutoRelease] = useState(true);
  const [parts, setParts] = useState<Parts>({});
  const [step, setStep] = useState<"choose" | "confirm">("choose");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dfm, setDfm] = useState<DfmGate[]>([]);
  const [dfmAccepted, setDfmAccepted] = useState(false);
  const partsGen = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    api<Version[]>("GET", `/documents/${docId}/versions`).then(
      (v) => {
        setVersions(v);
        setVersionName(`V${v.length + 1}`);
        const start = v.find((x) => x.id === initialVersion);
        if (start) setVersionId(start.id);
      },
      () => setVersions([]),
    );
    api<RevisionEntry[]>("GET", `/documents/${docId}/revisions`).then(setHistory, () => setHistory([]));
    api<{ document: AclEntry[]; project: AclEntry[] }>("GET", `/documents/${docId}/permissions`).then(
      (p) => {
        const m = new Map<string, AclEntry>();
        for (const a of [...p.document, ...p.project]) if (a.principal_type === "user" && a.principal_id !== me.user.id && a.role !== "viewer") m.set(a.principal_id, a);
        setPeople([...m.values()]);
      },
      () => setPeople([]),
    );
  }, [docId, me.user.id, initialVersion]);

  // The tabs of the version being released (it may predate a tab, or still have a deleted one).
  useEffect(() => {
    partsGen.current += 1;
    setParts({});
    if (versionId === NEW) {
      setVersionDoc(null);
      return;
    }
    let alive = true;
    setVersionDoc(null);
    api<Version & { doc: Document }>("GET", `/documents/${docId}/versions/${encodeURIComponent(versionId)}`).then(
      (v) => alive && setVersionDoc(v.doc),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [docId, versionId, branch]);
  const source = versionId === NEW ? doc : versionDoc;
  const at = versionId === NEW ? `branch:${branch}` : `version:${versionId}`;

  const tabs = useMemo(() => (source ? orderedTabs(source).filter((t) => t.kind.type !== "bom") : []), [source]);
  const candidates = useMemo(() => {
    const out: Candidate[] = [];
    for (const t of tabs) {
      out.push({ key: itemKey(t.id), tabId: t.id, partId: null, name: t.name, kind: t.kind.type });
      const ps = parts[t.id];
      if (Array.isArray(ps)) out.push(...ps);
    }
    return out;
  }, [tabs, parts]);
  // Part numbers start from each item's last revision; once typed, the person's text stays.
  const pickOf = (c: Candidate): Pick => picks[c.key] ?? { on: false, partNumber: defaultPartNumber(pastOf(c.key, history)), revision: "" };
  const allPicks = useMemo(() => Object.fromEntries(candidates.map((c) => [c.key, pickOf(c)])), [candidates, picks, history]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = candidates.filter((c) => allPicks[c.key].on);
  const checks = checkRows(candidates, allPicks, history, versionId === NEW ? null : versionId);
  const errors = chosen.filter((c) => checks[c.key]?.error);
  const warnings = chosen.filter((c) => checks[c.key]?.warning);
  const version = versions?.find((v) => v.id === versionId) ?? null;
  const set = (c: Candidate, patch: Partial<Pick>) => setPicks((s) => ({ ...s, [c.key]: { ...pickOf(c), ...(s[c.key] ?? {}), ...patch } }));

  const loadParts = (tabId: string) => {
    if (parts[tabId]) {
      setParts((s) => {
        const n = { ...s };
        delete n[tabId];
        return n;
      });
      return;
    }
    const gen = partsGen.current;
    setParts((s) => ({ ...s, [tabId]: "loading" }));
    const tab = tabs.find((t) => t.id === tabId);
    serverRegen(docId, branch, at)
      .regen(source ?? doc, tabId)
      .then(
        (r) => {
          if (!mountedRef.current || partsGen.current !== gen) return;
          setParts((s) =>
            s[tabId] === "loading"
              ? {
                  ...s,
                  [tabId]: r.bodies
                    .filter((b) => b.kind !== "surface")
                    .map((b) => ({ key: itemKey(tabId, b.id), tabId, partId: b.id, name: b.name ?? b.id, parent: tab?.name, kind: "part" })),
                }
              : s,
          );
        },
        (e) => {
          if (!mountedRef.current || partsGen.current !== gen) return;
          setParts((s) => (s[tabId] === "loading" ? { ...s, [tabId]: { error: friendlyError(e) } } : s));
        },
      );
  };

  const reason = !versions
    ? "Loading the versions…"
    : versionId === NEW && !versionName.trim()
      ? "Name the version to save"
      : !chosen.length
        ? "Choose at least one item to release"
        : errors.length
          ? checks[errors[0].key].error!
          : null;
  const finalTitle = title.trim() || `Release of ${chosen.map((c) => c.name).join(", ")}`;
  const asked = (people ?? []).filter((p) => approvers.has(p.principal_id));

  // R7-I: the manufacturability gate of the Components being released (off unless a part declares its process).
  const gatedKey = step === "confirm" && source ? [...new Set(chosen.map((c) => c.tabId))].filter((t) => source.tabs[t]?.kind.type === "part_studio" && dfmGateMode(source.tabs[t] as never) !== "off").join(",") : "";
  useEffect(() => {
    setDfmAccepted(false);
    if (!gatedKey || !source) return setDfm([]);
    const tabsOn = gatedKey.split(",");
    const regen = serverRegen(docId, branch, at);
    let alive = true;
    setDfm(tabsOn.map((t) => ({ tab: t, name: source.tabs[t]?.name ?? t, mode: dfmGateMode(source.tabs[t] as never) as "warn" | "block" })));
    for (const t of tabsOn) {
      regen.dfm!({ tab: t, tier: "all" }).then(
        (r) => alive && setDfm((d) => d.map((g) => (g.tab === t ? { ...g, counts: (r as { summary: { errors: number; warnings: number; waived: number } }).summary } : g))),
        (e) => alive && setDfm((d) => d.map((g) => (g.tab === t ? { ...g, error: friendlyError(e) } : g))),
      );
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gatedKey, docId, branch, at]);
  const dfmErrors = dfm.reduce((n, g) => n + (g.counts?.errors ?? 0), 0);
  const dfmWarnings = dfm.reduce((n, g) => n + (g.counts?.warnings ?? 0), 0);
  const dfmBlocks = dfm.some((g) => g.mode === "block" && (g.counts?.errors ?? 0) > 0);
  const dfmWarns = !dfmBlocks && dfmErrors + dfmWarnings > 0;
  const dfmReason = !dfm.length
    ? null
    : dfm.some((g) => !g.counts && !g.error)
      ? "Checking manufacturability…"
      : dfmBlocks
        ? "Manufacturability errors block this release."
        : dfmWarns && !dfmAccepted
          ? "Confirm that you release with the manufacturability issues."
          : null;

  const submit = async () => {
    if (busy || reason || dfmReason) return;
    setBusy(true);
    setError(null);
    try {
      let vid = versionId;
      if (vid === NEW) {
        const v = await api<Version>("POST", `/documents/${docId}/versions`, { name: versionName.trim(), branch, description: `Saved for the release “${finalTitle}”.` });
        vid = v.id;
        setVersions((cur) => (cur ? [v, ...cur.filter((x) => x.id !== v.id)] : [v]));
        setVersionId(v.id);
        changed("versions");
      }
      const r = await api<Created>("POST", `/documents/${docId}/releases`, {
        version_id: vid,
        title: finalTitle,
        notes,
        items: chosen.map((c) => ({ tab_id: c.tabId, part_id: c.partId ?? undefined, part_number: allPicks[c.key].partNumber.trim() || undefined, revision: allPicks[c.key].revision.trim() || undefined })),
        approvers: [...approvers],
        auto_release: approvers.size ? autoRelease : true,
      });
      changed("releases");
      const link = itemLink({ docId, branch }, "release", r.id);
      const report = r.dfm?.report;
      toast({
        title: r.state === "released" ? `Released ${finalTitle}` : r.state === "approved" ? `Approved ${finalTitle}` : `Sent ${finalTitle} for approval`,
        description:
          r.state === "pending" && asked.length
            ? `${asked.map((a) => a.principal_name).join(", ")} ${asked.length === 1 ? "was" : "were"} asked to approve.`
            : r.state === "approved"
              ? "Ready to release manually."
              : undefined,
        tone: "success",
        action:
          r.state === "pending" && approvers.size
            ? { label: "Copy link for approvers", run: () => void copyText(link, "Link") }
            : report
              ? { label: "Download the DFM report", run: () => window.open(`/api/documents/${encodeURIComponent(docId)}/blobs/${report.hash}`, "_blank", "noopener") }
              : undefined,
      });
      onCreated(r);
    } catch (e) {
      setError(friendlyError(e));
      setStep("choose");
    } finally {
      setBusy(false);
    }
  };

  const versionLabel = versionId === NEW ? `${versionName.trim() || "a new version"}, saved from ${branch} now` : version ? `${version.name} (${version.branch_name})` : "the chosen version";

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={step === "choose" ? "New release" : "Confirm the release"}
      description={step === "choose" ? "Pin parts of a version to their next revision. Released revisions never change." : undefined}
      size={800}
      className="co-release-dialog"
      onSubmit={() => (step === "choose" ? !reason && setStep("confirm") : void submit())}
      footer={
        step === "choose" ? (
          <>
            {chosen.length > 0 && <span className="co-release-count">{plural(chosen.length, "item", "items")} chosen</span>}
            <Button variant="secondary" onClick={onClose}>
              {phrase("Cancel")}
            </Button>
            <Button type="submit" variant="primary" trailingIcon={ArrowRight} disabled={!!reason} disabledReason={reason ?? ""}>
              {phrase("Review release")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" icon={ArrowLeft} onClick={() => setStep("choose")} disabled={busy} disabledReason="Creating the release…">
              {phrase("Back")}
            </Button>
            <Button type="submit" variant="primary" icon={Stamp} loading={busy} disabled={!!dfmReason} disabledReason={dfmReason ?? ""}>
              {versionId === NEW ? "Create version and release" : asked.length ? "Send for approval" : "Create release"}
            </Button>
          </>
        )
      }
    >
      {step === "choose" ? (
        <div className="co-form co-release-form">
          <div className="co-form-row">
            <Field label="Version" hint={versionId === NEW ? `Saves ${branch} as it is now, then releases from it.` : version ? `Saved by ${version.created_by.name}.` : undefined}>
              <Select
                value={versionId}
                onValueChange={setVersionId}
                options={[
                  { value: NEW, label: `Current state of ${branch} (new version)`, icon: Milestone },
                  ...(versions ?? []).map((v) => ({ value: v.id, label: `${v.name} · ${v.branch_name}`, icon: Milestone })),
                ]}
              />
            </Field>
            {versionId === NEW && (
              <Field label="New version name" error={versionName.trim() ? undefined : "Name the version"}>
                <Input value={versionName} onChange={(e) => setVersionName(e.target.value)} />
              </Field>
            )}
          </div>
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={chosen.length ? finalTitle : "Initial release"} autoFocus />
          </Field>

          <div className="co-release-table-wrap">
            <table className="co-release-table" aria-label={phrase("Items to release")}>
              <thead>
                <tr>
                  <th scope="col">{phrase("Item")}</th>
                  <th scope="col">{phrase("Part number")}</th>
                  <th scope="col">{phrase("Revision")}</th>
                </tr>
              </thead>
              <tbody>
                {!source ? (
                  <tr>
                    <td colSpan={3}>
                      <span className="co-hint">{phrase("Loading the version…")}</span>
                    </td>
                  </tr>
                ) : (
                  candidates.map((c) => {
                    const p = allPicks[c.key];
                    const past = pastOf(c.key, history);
                    const check = p.on ? checks[c.key] : undefined;
                    const Glyph = elementKindIcon(c.kind === "part" ? "part_studio" : c.kind);
                    const ps = c.partId ? undefined : parts[c.tabId];
                    const msgId = `co-rel-msg-${c.key.replace(/[^\w-]/g, "_")}`;
                    return (
                      <Fragment key={c.key}>
                        <tr className={cx("release-pick", c.partId && "is-part", p.on && "is-on", check?.error && "is-invalid")}>
                          <td className="co-release-item-cell">
                            <span className="co-release-item-line">
                              {c.kind === "part_studio" ? (
                                <IconButton
                                  label={ps ? `Hide the parts of ${c.name}` : `Release parts of ${c.name} separately`}
                                  icon={ps ? ChevronDown : ChevronRight}
                                  size={24}
                                  tooltipSide="right"
                                  aria-expanded={!!ps}
                                  onClick={() => loadParts(c.tabId)}
                                />
                              ) : (
                                <span className="co-release-indent" aria-hidden="true" />
                              )}
                              <Checkbox
                                checked={p.on}
                                onCheckedChange={(on) => set(c, { on })}
                                label={
                                  <span className="co-release-item-name">
                                    <Glyph size={16} aria-hidden="true" className="co-row-icon" />
                                    {c.name}
                                  </span>
                                }
                                aria-describedby={check ? msgId : undefined}
                              />
                            </span>
                          </td>
                          <td>
                            <Input size={24} aria-label={`Part number for ${c.name}`} placeholder={phrase("Part number")} value={p.partNumber} disabled={!p.on} onChange={(e) => set(c, { partNumber: e.target.value })} />
                          </td>
                          <td className="co-release-rev">
                            {past.current && (
                              <Badge size="sm" variant="outline" className="num">
                                {past.current.revision}
                              </Badge>
                            )}
                            {past.current && <ArrowRight size={12} aria-label="then" />}
                            <Input
                              size={24}
                              className="co-release-rev-input num"
                              aria-label={`Revision for ${c.name}`}
                              placeholder={past.next}
                              value={p.revision}
                              disabled={!p.on}
                              onChange={(e) => set(c, { revision: e.target.value })}
                            />
                          </td>
                        </tr>
                        {check && (
                          <tr className={cx("co-release-msg", check.error ? "is-error" : "is-warning")}>
                            <td colSpan={3} id={msgId}>
                              {check.error ? <CircleAlert size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />}
                              {check.error ?? check.warning}
                            </td>
                          </tr>
                        )}
                        {ps === "loading" && (
                          <tr className="co-release-msg">
                            <td colSpan={3}>
                              <Spinner size={12} /> {phrase("Finding the parts of")} {c.name} at this version…
                            </td>
                          </tr>
                        )}
                        {ps && !Array.isArray(ps) && ps !== "loading" && (
                          <tr className="co-release-msg is-error">
                            <td colSpan={3}>{ps.error}</td>
                          </tr>
                        )}
                        {Array.isArray(ps) && !ps.length && (
                          <tr className="co-release-msg">
                            <td colSpan={3}>{c.name} has no parts at this version.</td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <Field label="Notes" hint="What changed in this revision.">
            <Textarea rows={2} autoGrow value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <fieldset className="co-fieldset">
            <legend className="co-legend">{phrase("Approvers")}</legend>
            {people == null ? (
              <p className="co-hint">{phrase("Loading…")}</p>
            ) : people.length ? (
              <div className="co-release-people">
                {people.map((p) => (
                  <Checkbox
                    key={p.principal_id}
                    checked={approvers.has(p.principal_id)}
                    onCheckedChange={(on) =>
                      setApprovers((s) => {
                        const n = new Set(s);
                        if (on) n.add(p.principal_id);
                        else n.delete(p.principal_id);
                        return n;
                      })
                    }
                    label={p.principal_name}
                  />
                ))}
              </div>
            ) : (
              <p className="co-hint">{phrase("Share the document with someone who can comment to ask them for approval.")}</p>
            )}
            {approvers.size > 0 && (
              <Toggle size="sm" checked={autoRelease} onCheckedChange={setAutoRelease} label="Release as soon as everyone approves" description={autoRelease ? undefined : "You release it yourself once it is approved."} />
            )}
          </fieldset>
          {error && (
            <p className="co-error" role="alert">
              <CircleAlert size={14} aria-hidden="true" />
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="co-release-confirm">
          <p className="co-release-lock">
            <Lock size={16} aria-hidden="true" />
            <span>
              {phrase("These revisions are pinned to")} <b>{versionLabel}</b>. Once released they never change: a later change needs a new revision.
            </span>
          </p>
          <table className="co-release-table is-summary" aria-label={phrase("What is released")}>
            <thead>
              <tr>
                <th scope="col">{phrase("Item")}</th>
                <th scope="col">{phrase("Part number")}</th>
                <th scope="col">{phrase("Revision")}</th>
              </tr>
            </thead>
            <tbody>
              {chosen.map((c) => {
                const p = allPicks[c.key];
                const past = pastOf(c.key, history);
                return (
                  <tr key={c.key}>
                    <td>
                      {c.name}
                      {c.parent && <span className="co-muted"> · {c.parent}</span>}
                    </td>
                    <td className="num">{p.partNumber.trim() || <span className="co-muted">{phrase("None")}</span>}</td>
                    <td className="num">
                      {past.current && (
                        <>
                          {past.current.revision} <ArrowRight size={12} aria-label="then" className="co-value-arrow" />{" "}
                        </>
                      )}
                      <b>{p.revision.trim() || past.next}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="co-release-facts">
            <li>
              <b>{finalTitle}</b>
              {notes.trim() && <span className="co-muted"> · {notes.trim()}</span>}
            </li>
            <li>
              {asked.length
                ? `${asked.map((a) => a.principal_name).join(", ")} ${asked.length === 1 ? "is" : "are"} asked to approve. ${autoRelease ? "It is released when everyone has approved." : "Once approved, you release it yourself."} You can copy a link for them after this step.`
                : "Nobody is asked to approve: it is released at once."}
            </li>
            {dfm.length > 0 && (
              <li className={cx("co-release-dfm", dfmBlocks ? "is-error" : dfmWarns ? "is-warning" : "is-ok")} aria-live="polite">
                <span className="co-release-dfm-head">
                  {dfmBlocks ? <CircleX size={14} aria-hidden="true" /> : dfmWarns ? <TriangleAlert size={14} aria-hidden="true" /> : dfm.every((g) => g.counts) ? <CircleCheck size={14} aria-hidden="true" /> : <Spinner size={12} />}
                  <b>{phrase("Manufacturability")}</b>
                  {dfm.map((g) => (
                    <span key={g.tab} className="co-release-dfm-count">
                      {g.name}: {g.error ? g.error : !g.counts ? "checking…" : g.counts.errors + g.counts.warnings ? [g.counts.errors ? plural(g.counts.errors, "error", "errors") : "", g.counts.warnings ? plural(g.counts.warnings, "warning", "warnings") : ""].filter(Boolean).join(", ") : "no issues"}
                      {g.counts?.waived ? ` (${g.counts.waived} waived)` : ""}
                    </span>
                  ))}
                </span>
                {dfmBlocks && (
                  <span>
                    {plural(dfmErrors, "error blocks", "errors block")} this release: the document's manufacturability gate is set to block. Fix or waive them in the Manufacturability panel, or set the gate to warn.
                  </span>
                )}
                {dfmWarns && (
                  <Checkbox checked={dfmAccepted} onCheckedChange={setDfmAccepted} label="Release with these manufacturability issues" description="The server checks the released version again and attaches its report to the release." />
                )}
                {(dfmBlocks || dfmWarns) && (
                  <Button size="sm" variant="secondary" icon={Factory} className="co-release-dfm-open" onClick={() => {
                    const t = dfm.find((g) => (g.counts?.errors ?? 0) + (g.counts?.warnings ?? 0) > 0)?.tab ?? dfm[0].tab;
                    onClose();
                    openDfmPanel(t);
                  }}>
                    {phrase("Open Manufacturability")}
                  </Button>
                )}
              </li>
            )}
            {warnings.map((c) => (
              <li key={c.key} className="co-release-warning">
                <TriangleAlert size={14} aria-hidden="true" />
                {c.name}: {checks[c.key].warning}
              </li>
            ))}
          </ul>
          {error && (
            <p className="co-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
