/**
 * The Derived feature's own section of its dialog (R6): where the parts come
 * from (a Component here, or one in another document at a pinned version
 * or its main branch), the configuration, and which parts and sketches.
 * A pinned version offers "Update to latest", so a newer version is taken
 * only when asked for.
 */
import { phrase } from "../../i18n";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api/http";
import type { Document, ParamValue } from "../../doc/types";
import { orderedTabs } from "../../doc/types";
import { Button, Checkbox, Field, Segmented, Select, Spinner } from "../../ui";
import { VIEW_ONLY } from "../disabled";
import { derivedSummary, latestVersion, type DerivedData, type VersionInfo } from "./derived";
import "./r6.css";

interface Props {
  doc: Document;
  /** This Component (it cannot derive from itself). */
  tabId: string;
  params: Record<string, ParamValue>;
  data?: DerivedData;
  readOnly: boolean;
  /** Local mode: other documents need a server. */
  local: boolean;
  onChangeMany(values: Record<string, ParamValue>): void;
}

const text = (v: ParamValue | undefined) => (v?.t === "text" ? v.v : "");
const ids = (v: ParamValue | undefined): string[] => (v?.t === "json" && Array.isArray(v.v) ? (v.v as string[]) : []);
const T = (v: string): ParamValue => ({ t: "text", v });
const J = (v: string[]): ParamValue => ({ t: "json", v });

interface DocRow { id: string; name: string; project_name?: string }

export function DerivedPanel(p: Props) {
  const document = text(p.params.document);
  const other = !!document && document !== p.doc.id;
  const [where, setWhere] = useState<"here" | "other">(other ? "other" : "here");
  const version = text(p.params.version);
  const tab = text(p.params.tab);
  const cfg = text(p.params.configuration);
  const parts = ids(p.params.parts);
  const sketches = ids(p.params.sketches);

  // Another document: its list, versions and Components.
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  const [remote, setRemote] = useState<Document | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (where !== "other" || p.local || docs) return;
    setFailed(null);
    api<DocRow[]>("GET", "/documents?limit=200").then((d) => setDocs(d.filter((x) => x.id !== p.doc.id)), () => setFailed("Couldn't list your documents."));
  }, [where, p.local, docs, p.doc.id]);
  useEffect(() => {
    if (!other || p.local) return;
    let live = true;
    setVersions(null);
    api<VersionInfo[]>("GET", `/documents/${document}/versions`).then((v) => live && setVersions(v), () => live && setVersions([]));
    return () => {
      live = false;
    };
  }, [document, other, p.local]);
  useEffect(() => {
    setFailed(null);
    if (!other || p.local) return;
    let live = true;
    setRemote(null);
    const path = version ? `/documents/${document}/versions/${version}` : `/documents/${document}/branches/main`;
    api<{ doc: Document }>("GET", path).then((r) => live && setRemote(r.doc), () => live && setFailed("Couldn't open that document or version."));
    return () => {
      live = false;
    };
  }, [document, version, other, p.local]);

  const source = other ? remote : p.doc;
  const studios = useMemo(() => (source ? orderedTabs(source).filter((t) => t.kind.type === "part_studio" && !(source === p.doc && t.id === p.tabId)) : []), [source, p.doc, p.tabId]);
  const configurations = useMemo(() => {
    const k = source?.tabs[tab]?.kind as { configurations?: Record<string, unknown> } | undefined;
    return Object.keys(k?.configurations ?? {});
  }, [source, tab]);
  const latest = latestVersion(versions ?? []);
  const set = (v: Record<string, ParamValue>) => !p.readOnly && p.onChangeMany(v);
  const nameOfSource = (id: string) => studios.find((t) => t.id === id)?.name ?? "";

  return (
    <div className="ps-r6-derived">
      <Segmented
        aria-label={phrase("Derive from")}
        value={where}
        onValueChange={(v) => {
          setFailed(null);
          setWhere(v as "here" | "other");
          if (v === "here" && other) set({ document: T(""), version: T(""), tab: T(""), configuration: T(""), parts: J([]), sketches: J([]) });
        }}
        options={[
          { value: "here", label: "This document" },
          { value: "other", label: "Another document", disabled: p.local },
        ]}
      />
      {p.local && <p className="ps-r6-hint">{phrase("Parts from another document need a Thrivima server.")}</p>}
      {where === "other" && !p.local && (
        <>
          <Field label="Document">
            <Select
              value={other ? document : ""}
              placeholder={docs ? "Choose a document" : "Loading…"}
              disabled={p.readOnly || !docs}
              onValueChange={(d) => set({ document: T(d), version: T(""), tab: T(""), configuration: T(""), parts: J([]), sketches: J([]) })}
              options={(docs ?? []).map((d) => ({ value: d.id, label: d.project_name ? `${d.name} (${d.project_name})` : d.name }))}
            />
          </Field>
          {other && (
            <Field label="Version" hint="A version keeps the parts as they were; the main branch follows every change.">
              <div className="ps-r6-row">
                <Select
                  value={version || "__main"}
                  disabled={p.readOnly || !versions}
                  onValueChange={(v) => set({ version: T(v === "__main" ? "" : v) })}
                  options={[{ value: "__main", label: "Main branch (latest)" }, ...(versions ?? []).map((v) => ({ value: v.id, label: v.name }))]}
                />
                {version && latest && latest.id !== version && (
                  <Button size="sm" variant="secondary" disabled={p.readOnly} disabledReason={VIEW_ONLY} onClick={() => set({ version: T(latest.id) })}>
                    <RefreshCw size={14} aria-hidden="true" /> {phrase("Update to")} {latest.name}
                  </Button>
                )}
              </div>
            </Field>
          )}
        </>
      )}
      {failed && <p className="ps-r6-hint is-error" role="alert">{failed}</p>}
      <Field label="Component">
        {other && !remote ? (
          <Spinner size={16} label="Opening the document" />
        ) : (
          <Select
            value={tab}
            placeholder={studios.length ? "Choose a Component" : "No other Component"}
            disabled={p.readOnly || !studios.length}
            onValueChange={(t) => set({ tab: T(t), configuration: T(""), parts: J([]), sketches: J([]), source_name: T(nameOfSource(t)) })}
            options={studios.map((t) => ({ value: t.id, label: t.name }))}
          />
        )}
      </Field>
      {configurations.length > 0 && (
        <Field label="Configuration">
          <Select value={cfg || "__default"} disabled={p.readOnly} onValueChange={(c) => set({ configuration: T(c === "__default" ? "" : c), parts: J([]) })} options={[{ value: "__default", label: "Default" }, ...configurations.map((c) => ({ value: c, label: c }))]} />
        </Field>
      )}
      {tab && p.data && (
        <>
          <fieldset className="ps-r6-list">
            <legend>{phrase("Parts")}</legend>
            <Checkbox label="All parts" checked={!parts.length} disabled={p.readOnly} onCheckedChange={(on) => on && set({ parts: J([]) })} />
            {p.data.parts.map((x) => (
              <Checkbox
                key={x.id}
                label={x.name}
                checked={parts.includes(x.id)}
                disabled={p.readOnly}
                onCheckedChange={(on) => set({ parts: J(on ? [...parts, x.id] : parts.filter((i) => i !== x.id)) })}
              />
            ))}
          </fieldset>
          {p.data.sketches.length > 0 && (
            <fieldset className="ps-r6-list">
              <legend>{phrase("Sketches")}</legend>
              {p.data.sketches.map((x) => (
                <Checkbox
                  key={x.id}
                  label={x.name}
                  checked={sketches.includes(x.id)}
                  disabled={p.readOnly}
                  onCheckedChange={(on) => set({ sketches: J(on ? [...sketches, x.id] : sketches.filter((i) => i !== x.id)) })}
                />
              ))}
            </fieldset>
          )}
          <p className="ps-r6-hint" role="status">{derivedSummary(p.data, parts, sketches)}</p>
        </>
      )}
    </div>
  );
}
