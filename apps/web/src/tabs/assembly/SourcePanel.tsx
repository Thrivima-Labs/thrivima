/**
 * The Source dock panel (useInstanceSource.tsx): the selected instance's
 * document, Component and part, what it follows (a pinned version, the
 * workspace or a branch), the document's versions and branches with their
 * dates to switch to, Update to latest, Relink to another part, and what the
 * last switch changed (size, mates that no longer hold).
 */
import { phrase } from "../../i18n";
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowUpCircle, ExternalLink, GitBranch, Link2, Tag } from "lucide-react";
import { api } from "../../api/http";
import type { DocInfo } from "../../api/types";
import { Badge, Button, Field, Select, Spinner, relativeTime } from "../../ui";
import { why } from "../../partstudio/disabled";
import { BRANCH_PIN, isLinked, latestVersion, linkedDocument, type LinkVersion } from "./crossDoc";
import { docVersions, partsAt, type SourceApi } from "./useInstanceSource";

const WORKSPACE = "__workspace";
// check-ui-allow glyph-icon: the multiplication sign of a size, not an icon
const TIMES = "×";
const RO = "View only: you can't change this document.";
const mm = (v: number[]) => `${v.map((x) => Math.round(x * 100) / 100).join(` ${TIMES} `)} mm`;

export default function SourcePanel({ api: s }: { api: SourceApi }) {
  const t = s.target;
  // A linked Component's name, from the other document as the instance reads it.
  const [linkedTab, setLinkedTab] = useState<string | null>(null);
  const srcKey = t ? JSON.stringify(t.source) : "";
  useEffect(() => {
    setLinkedTab(null);
    if (!t || !isLinked(t.source)) return;
    let alive = true;
    linkedDocument(t.source.document!, t.source.version).then((d) => alive && setLinkedTab(d.tabs[t.source.tab]?.name ?? null), () => undefined);
    return () => {
      alive = false;
    };
  }, [srcKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!t) return <div className="dt-source" data-source-panel><p className="dt-panel-note">{phrase("Select an instance, or right-click one and choose Source, to see where its part comes from.")}</p></div>;
  const doc = s.host.session.doc();
  const linked = isLinked(t.source);
  const ro = s.host.readOnly ? RO : null;
  const versions: LinkVersion[] = s.versions && "versions" in s.versions ? s.versions.versions : [];
  const branches = s.versions && "branches" in s.versions ? s.versions.branches.filter((b) => b.name !== "main") : [];
  const noAccess = s.versions && "error" in s.versions ? s.versions.error : null;
  const latest = latestVersion(versions);
  const body = s.host.bodyOf(t);
  const pin = t.source.version ?? null;
  const tabName = linked ? linkedTab : doc.tabs[t.source.tab]?.name;

  return (
    <div className="dt-source" data-source-panel data-source-instance={t.id} data-source-version={linked ? pin ?? "workspace" : "own"}>
      <dl className="dt-source-facts">
        <dt>{phrase("Instance")}</dt><dd className="ui-truncate">{s.host.nameOf(t.id)}</dd>
        <dt>{phrase("Document")}</dt><dd className="ui-truncate" data-source-doc>{linked ? t.source.document_name || t.source.document : `${doc.name} (this document)`}</dd>
        <dt>{phrase("Component")}</dt><dd className="ui-truncate">{tabName ?? t.source.tab}</dd>
        <dt>{phrase("Part")}</dt><dd className="ui-truncate">{body?.name ? `${body.name} (${t.source.part})` : t.source.part}</dd>
        <dt>{phrase("Follows")}</dt>
        <dd data-source-state>
          {s.state?.label}
          {s.state?.updateAvailable && <Badge tone="warning" className="dt-source-badge">{phrase("Update available")}</Badge>}
        </dd>
      </dl>
      <div className="dt-source-actions">
        <Button size="sm" variant="secondary" icon={ExternalLink} onClick={s.openSource}>{phrase("Open source document")}</Button>
        {linked && (
          <Button size="sm" variant={s.state?.updateAvailable ? "primary" : "secondary"} icon={ArrowUpCircle} data-source-update
            {...why(ro ?? (!latest ? "Its document has no versions yet." : pin === latest.id ? "Already on the latest version." : null))}
            onClick={() => latest && void s.switchTo(latest.id)}>
            {latest ? `Update to latest (${latest.name})` : "Update to latest"}
          </Button>
        )}
      </div>
      {s.busy && <p className="dt-panel-note" role="status"><Spinner size={12} /> {s.busy}</p>}
      {s.problem && (
        <p className="dt-source-problem" role="alert" data-source-problem={s.problem.kind}>
          <AlertTriangle size={14} aria-hidden="true" /> {s.problem.message} Nothing was changed.
        </p>
      )}
      {s.report && (
        <div className={`dt-source-report${s.report.mates.length ? " is-warning" : ""}`} role="status" data-source-report>
          {s.report.size ? <p>{phrase("Now from")} {s.report.to}: the part changed size, {mm(s.report.size.before)} → {mm(s.report.size.after)}.</p> : <p>{phrase("Now from")} {s.report.to}; the part kept its size.</p>}
          {s.report.mates.length > 0 && <p data-source-mates>These mates no longer hold: {s.report.mates.join(", ")}. Parts were not moved to hide it; edit the mates or switch back (Undo).</p>}
        </div>
      )}

      {linked && (
        <section className="dt-source-group" aria-label={phrase("Versions and branches")}>
          <h3 className="dt-source-title">{phrase("Switch version")}</h3>
          {noAccess ? (
            <p className="dt-source-problem" role="alert">{phrase("You don't have access to this document, so its versions can't be listed.")}</p>
          ) : !s.versions ? (
            <p className="dt-panel-note"><Spinner size={12} /> {phrase("Loading versions…")}</p>
          ) : (
            <ul className="list dt-source-versions" aria-label={phrase("Versions")}>
              {versions.slice().sort((a, b) => b.created_at - a.created_at).map((v) => (
                <VersionRow key={v.id} icon={Tag} label={v.name} detail={`${relativeTime(v.created_at)}${latest?.id === v.id ? " · latest" : ""}`} current={pin === v.id} ro={ro} onUse={() => void s.switchTo(v.id)} />
              ))}
              <VersionRow icon={GitBranch} label="Workspace" detail="main, follows its changes" current={pin == null} ro={ro} onUse={() => void s.switchTo(null)} useLabel="Follow" />
              {branches.map((b) => (
                <VersionRow key={b.id} icon={GitBranch} label={`Branch ${b.name}`} detail="follows its changes" current={pin === `${BRANCH_PIN}${b.name}`} ro={ro} onUse={() => void s.switchTo(`${BRANCH_PIN}${b.name}`)} useLabel="Follow" />
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="dt-source-group" aria-label={phrase("Relink")}>
        <h3 className="dt-source-title">{phrase("Relink")}</h3>
        {s.relinkOpen ? <RelinkForm s={s} /> : (
          <Button size="sm" variant="ghost" icon={Link2} {...why(ro)} onClick={() => s.setRelinkOpen(true)}>{phrase("Relink to another part…")}</Button>
        )}
      </section>
    </div>
  );
}

function VersionRow({ icon: Icon, label, detail, current, ro, onUse, useLabel = "Use" }: { icon: typeof Tag; label: string; detail: string; current: boolean; ro: string | null; onUse: () => void; useLabel?: string }) {
  return (
    <li className={`list-row dt-row dt-source-version${current ? " is-selected" : ""}`} data-source-row={label}>
      <Icon size={14} aria-hidden="true" className="dt-row-glyph" />
      <span className="dt-mate-text">
        <span className="ui-truncate dt-mate-name">{label}</span>
        <span className="ui-truncate dt-mate-parts">{detail}</span>
      </span>
      {current ? <Badge tone="neutral">{phrase("Current")}</Badge> : <Button size="sm" variant="secondary" aria-label={`${useLabel} ${label}`} {...why(ro)} onClick={onUse}>{useLabel}</Button>}
    </li>
  );
}

/** Pick a document (this one included), a version and a part; Relink puts it in the instance's place. */
function RelinkForm({ s }: { s: SourceApi }) {
  const doc = s.host.session.doc();
  const [docs, setDocs] = useState<DocInfo[] | null>(null);
  const [docId, setDocId] = useState(doc.id);
  const [version, setVersion] = useState(WORKSPACE);
  const [vs, setVs] = useState<LinkVersion[]>([]);
  const [parts, setParts] = useState<{ tab: string; tabName: string; part: string; name: string }[] | null>(null);
  const [pick, setPick] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<DocInfo[]>("GET", "/documents?limit=200").then((d) => setDocs(d.filter((x) => !x.trashed_at)), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const own = docId === doc.id;
  const name = own ? doc.name : docs?.find((d) => d.id === docId)?.name ?? "";
  useEffect(() => {
    setVs([]);
    setVersion(WORKSPACE);
    if (own) return;
    let alive = true;
    void docVersions(docId, true).then((v) => {
      if (!alive) return;
      if ("versions" in v) {
        setVs(v.versions);
        setVersion(latestVersion(v.versions)?.id ?? WORKSPACE);
      } else setError("You don't have access to that document.");
    });
    return () => {
      alive = false;
    };
  }, [docId, own]);
  const pinned = version === WORKSPACE ? null : version;
  useEffect(() => {
    setParts(null);
    setPick("");
    setError(null);
    let alive = true;
    const load = own
      ? Promise.all(Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").map(async (t) => (await s.host.regenOwn(t.id)).bodies.filter((b) => b.kind !== "surface").map((b) => ({ tab: t.id, tabName: t.name, part: b.id, name: b.name || t.name })))).then((r) => r.flat())
      : partsAt(docId, pinned, name);
    load.then((p) => alive && setParts(p), (e: unknown) => alive && (setParts([]), setError(e instanceof Error ? e.message : String(e))));
    return () => {
      alive = false;
    };
  }, [docId, pinned, own]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = parts?.find((p) => `${p.tab}/${p.part}` === pick) ?? null;
  return (
    <form className="dt-source-relink" aria-label={phrase("Relink to another part")} onSubmit={(e) => {
      e.preventDefault();
      if (chosen) void s.relink({ document: docId, tab: chosen.tab, part: chosen.part, version: pinned, document_name: name });
    }}>
      <Field label="Document" orientation="horizontal">
        <Select size={28} aria-label={phrase("Document")} value={docId} onValueChange={setDocId}
          options={[{ value: doc.id, label: `${doc.name} (this document)` }, ...(docs ?? []).filter((d) => d.id !== doc.id).map((d) => ({ value: d.id, label: d.name }))]} />
      </Field>
      {!own && (
        <Field label="Version" orientation="horizontal">
          <Select size={28} aria-label={phrase("Relink version")} value={version} onValueChange={setVersion}
            options={[...vs.slice().sort((a, b) => b.created_at - a.created_at).map((v) => ({ value: v.id, label: v.name })), { value: WORKSPACE, label: "Workspace (follows its changes)" }]} />
        </Field>
      )}
      <Field label="Part" orientation="horizontal">
        {parts == null ? <span className="dt-panel-note"><Spinner size={12} /> {phrase("Rebuilding…")}</span> : (
          <Select size={28} aria-label={phrase("Part")} value={pick} onValueChange={setPick} placeholder={parts.length ? "Pick a part" : "No solid parts"}
            options={parts.map((p) => ({ value: `${p.tab}/${p.part}`, label: `${p.name} · ${p.tabName}` }))} />
        )}
      </Field>
      {error && <p className="dt-source-problem" role="alert">{error}</p>}
      <div className="dt-source-actions">
        <Button size="sm" variant="ghost" type="button" onClick={() => s.setRelinkOpen(false)}>{phrase("Cancel")}</Button>
        <Button size="sm" variant="primary" type="submit" icon={Link2} {...why(s.host.readOnly ? RO : !chosen ? "Pick a part first." : null)}>{phrase("Relink")}</Button>
      </div>
    </form>
  );
}
