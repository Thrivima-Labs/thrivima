/**
 * "Insert from another document…" (lazy): parts that live in another
 * document, such as a shared library document of standard parts, inserted
 * as linked instances (tabs/assembly/crossDoc.ts). Pick a document, the version to pin (the
 * latest by default, or its workspace to follow its changes), then a part,
 * or one of its assemblies as a sub-assembly (moved as one body).
 * Below, every document this assembly links to, with the version it pins
 * and a way to move to another one, so a library change reaches an assembly
 * only when someone chooses it.
 */
import { phrase } from "../i18n";
import { FileBox, RefreshCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api/http";
import type { DocInfo, Version } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Op } from "../doc/types";
import type { RegenBody } from "../partstudio/regen";
import { latestVersion, linkedDocument, linkedUses, loadLinked, relinked, reloadLinked, versionLabel, type LinkVersion, type PartSource } from "../tabs/assembly/crossDoc";
import type { AssemblyInsertContext } from "../tabs/assembly/insertSources";
import { boxOf, boxSize, copyName, IDENT, newId } from "../tabs/assembly/model";
import { offWhen } from "../tabs/offWhen";
import { Button, Dialog, Field, Input, plural, Select, Spinner, toast } from "../ui";
import "../styles/library.css";

// check-ui-allow glyph-icon: the multiplication sign of a count or a size, not an icon
const TIMES = "×";

const WORKSPACE = "__workspace";

interface PartRow { tab: string; tabName: string; part: string; name: string; body: RegenBody | null; kind?: "assembly" }

export default function LinkedParts({ ctx, onClose, session }: { ctx: AssemblyInsertContext | null; onClose: () => void; session: DocSession }) {
  const open = !!ctx;
  const [docs, setDocs] = useState<DocInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!open) {
      setDocId(null);
      setPartKey(null);
      setParts(null);
      setVersions(null);
      setVersion(WORKSPACE);
      return;
    }
    let alive = true;
    setError(null);
    api<DocInfo[]>("GET", "/documents?limit=200").then(
      (d) => alive && setDocs(d),
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  const here = session.doc().id;
  const shown = (docs ?? []).filter((d) => d.id !== here && !d.trashed_at && d.name.toLowerCase().includes(query.trim().toLowerCase()));
  const [docId, setDocId] = useState<string | null>(null);
  const chosen = docs?.find((d) => d.id === docId) ?? null;

  // Versions of the chosen document: the latest is pinned unless the user picks its workspace.
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [version, setVersion] = useState<string>(WORKSPACE);
  useEffect(() => {
    setVersions(null);
    setVersion(WORKSPACE);
    if (!docId) return;
    let alive = true;
    api<Version[]>("GET", `/documents/${encodeURIComponent(docId)}/versions`).then((v) => {
      if (!alive) return;
      setVersions(v);
      setVersion(latestVersion(v)?.id ?? WORKSPACE);
    }, () => {
      if (!alive) return;
      setVersion(WORKSPACE);
      setVersions([]);
    });
    return () => {
      alive = false;
    };
  }, [docId]);
  const pin = version === WORKSPACE ? null : version;

  // Its Components' parts at that version, each rebuilt by the other document.
  const [parts, setParts] = useState<PartRow[] | null>(null);
  const [partKey, setPartKey] = useState<string | null>(null);
  useEffect(() => {
    setParts(null);
    setPartKey(null);
    if (!docId || versions == null) return;
    let alive = true;
    void (async () => {
      try {
        const doc = await linkedDocument(docId, pin);
        const studios = Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").sort((a, b) => (a.order < b.order ? -1 : 1));
        const settled = await Promise.allSettled(studios.map(async (t) => {
          const r = await loadLinked({ document: docId, tab: t.id, part: "", version: pin, document_name: doc.name });
          return r.bodies.filter((b) => b.kind !== "surface").map((b): PartRow => ({ tab: t.id, tabName: t.name, part: b.id, name: b.name || t.name, body: b }));
        }));
        const rows = settled.flatMap((s) => (s.status === "fulfilled" ? s.value : []));
        const failedCount = settled.filter((s) => s.status === "rejected").length;
        // Its assemblies too, as sub-assemblies (they move as one body in this assembly).
        const asms = ctx?.insertSubassembly
          ? Object.values(doc.tabs).filter((t) => t.kind.type === "assembly").sort((a, b) => (a.order < b.order ? -1 : 1))
            .map((t): PartRow => ({ tab: t.id, tabName: "Sub-assembly", part: "", name: t.name, body: null, kind: "assembly" }))
          : [];
        if (alive) {
          setParts([...rows, ...asms]);
          setError(failedCount > 0 ? `${plural(failedCount, "Component", "Components")} failed to rebuild; showing the remaining parts.` : null);
        }
      } catch (e) {
        if (alive) {
          setParts([]);
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [docId, versions, pin]);
  const part = parts?.find((p) => `${p.tab}/${p.part}` === partKey) ?? null;
  const [inserted, setInserted] = useState(0);

  const reason = ctx?.readOnlyReason ?? (!chosen ? "Pick a document first" : !part ? "Pick a part first" : null);
  const insert = () => {
    if (!ctx || reason || !part || !chosen) return;
    if (part.kind === "assembly") {
      void ctx.insertSubassembly?.({ document: chosen.id, tab: part.tab, version: pin, document_name: chosen.name }, part.name).then((ok) => ok && setInserted((n) => n + 1));
      return;
    }
    if (!part.body) return;
    const id = newId("i");
    const box = boxOf(part.body.positions, IDENT);
    const source: PartSource & { document: string; part: string } = { document: chosen.id, tab: part.tab, part: part.part, configuration: null, version: pin, document_name: chosen.name };
    const name = copyName(part.name, ctx.instances().map((i) => i.name));
    const value = { id, name, kind: "part", source, transform: ctx.placement(box), fixed: ctx.instances().length === 0, suppressed: false, hidden: false };
    const op = { op: "set_entry", tab: ctx.tabId, collection: "instances", id, value } as unknown as Op;
    if (!ctx.commit([op], [id])) return;
    setInserted((n) => n + 1);
    toast({ title: `Inserted ${name}`, description: `From ${chosen.name}, ${pin ? `pinned to ${versionLabel(versions ?? [], pin)}` : "following its workspace"}. It changes only when you update it here.` });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={phrase("Insert from another document")} size={800} className="lib-dialog lib-linked-dialog"
      description="Parts stay in their own document (a shared library, say); this assembly links to a version of them.">
      <form className="lib-linked" onSubmit={(e) => (e.preventDefault(), insert())}>
        <nav className="lib-nav" aria-label={phrase("Documents")}>
          <Input size={28} prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />} placeholder={phrase("Search documents")} aria-label={phrase("Search documents")}
            value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
          <ul className="lib-families ui-focus-inset" aria-label={phrase("Your documents")}>
            {docs == null && !error && <li className="lib-note"><Spinner size={12} /> {phrase("Loading your documents…")}</li>}
            {shown.map((d) => (
              <li key={d.id}>
                <button type="button" className="lib-family" aria-pressed={d.id === docId} onClick={() => setDocId(d.id)}>
                  <FileBox size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
                  <span className="lib-family-text">
                    <span className="lib-family-name ui-truncate">{d.name}</span>
                    <span className="lib-family-std ui-truncate">{d.project_name}</span>
                  </span>
                </button>
              </li>
            ))}
            {docs && !shown.length && <li className="lib-note">{query ? `No document matches “${query}”.` : "No other documents yet. Make one (a library of your standard parts) and its parts show here."}</li>}
          </ul>
        </nav>
        <section className="lib-linked-parts" aria-label={phrase("Parts")}>
          <Field label="Version" orientation="horizontal" hint={versions && !versions.length && chosen ? `${chosen.name} has no versions yet: make one there to pin it` : undefined}>
            <Select size={28} aria-label={phrase("Version")} value={version} onValueChange={setVersion} disabled={!chosen || versions == null}
              options={[...(versions ?? []).slice().sort((a, b) => b.created_at - a.created_at).map((v) => ({ value: v.id, label: versionLabel(versions ?? [], v.id) })), { value: WORKSPACE, label: versionLabel([], null) }]} />
          </Field>
          <ul className="lib-families ui-focus-inset" aria-label={phrase("Parts of the document")}>
            {!chosen && <li className="lib-note">{phrase("Pick a document to see its parts.")}</li>}
            {chosen && parts == null && <li className="lib-note"><Spinner size={12} /> {phrase("Rebuilding")} {chosen.name}…</li>}
            {parts?.map((p) => (
              <li key={`${p.tab}/${p.part}`}>
                <button type="button" className="lib-family" aria-pressed={`${p.tab}/${p.part}` === partKey} onClick={() => setPartKey(`${p.tab}/${p.part}`)}>
                  <span className="lib-family-text">
                    <span className="lib-family-name ui-truncate">{p.name}</span>
                    <span className="lib-family-std ui-truncate">{p.tabName}</span>
                  </span>
                </button>
              </li>
            ))}
            {chosen && parts && !parts.length && <li className="lib-note">{chosen.name} has no solid parts{pin ? " in this version" : ""}.</li>}
          </ul>
        </section>
        <section className="lib-detail" aria-label={phrase("Linked documents")}>
          {part && (
            <div className="lib-summary" aria-live="polite">
              <p className="lib-designation" data-linked-part={part.name}>{part.name}</p>
              <p className="lib-desc">{part.kind === "assembly" ? "A sub-assembly: it moves as one body; mate it by its faces or its parts' connectors" : (() => {
                const b = part.body ? boxOf(part.body.positions, IDENT) : null;
                return b ? `${boxSize(b).map((v) => Math.round(v * 10) / 10).join(` ${TIMES} `)} mm` : "";
              })()} · from {chosen?.name}, {pin ? versionLabel(versions ?? [], pin) : "its workspace"}</p>
            </div>
          )}
          {error && <p className="lib-warn" role="alert">{error}</p>}
          {ctx && <LinkedUsesList ctx={ctx} refresh={inserted} />}
        </section>
        <div className="lib-footer">
          <span className="lib-last" role="status" />
          <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Done")}</Button>
          <Button type="submit" variant="primary" size="md" {...offWhen(reason)}>{phrase("Insert")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The documents this assembly links to, each with the version its instances pin and a way to move them. */
function LinkedUsesList({ ctx, refresh }: { ctx: AssemblyInsertContext; refresh: number }) {
  const [, setTick] = useState(0);
  // Read on every render (a handful of instances): an insert or a move above shows at once.
  void refresh;
  const uses = linkedUses(ctx.instances());
  const [versions, setVersions] = useState<Record<string, LinkVersion[] | "none">>({});
  const ids = uses.map((u) => u.document).join(",");
  useEffect(() => {
    let alive = true;
    for (const u of uses) {
      // No access (or no such document): the row says so instead of offering versions.
      api<Version[]>("GET", `/documents/${encodeURIComponent(u.document)}/versions`).then(
        (v) => alive && setVersions((s) => ({ ...s, [u.document]: v })),
        () => alive && setVersions((s) => ({ ...s, [u.document]: "none" })),
      );
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, refresh]);
  if (!uses.length) return <p className="lib-meta">{phrase("Nothing in this assembly comes from another document yet.")}</p>;
  const move = (document: string, v: string | null, name: string) => {
    const changed = relinked(ctx.instances(), document, v);
    if (!changed.length) return;
    reloadLinked(document);
    const ops = changed.map((i) => ({ op: "set_entry", tab: ctx.tabId, collection: "instances", id: i.id, value: i }) as unknown as Op);
    if (ctx.commit(ops)) {
      toast({ title: `Updated ${plural(changed.length, "instance", "instances")} from ${name}`, description: v ? `Now pinned to ${versionLabel(Array.isArray(versions[document]) ? (versions[document] as LinkVersion[]) : [], v)}.` : "Now following its workspace." });
      setTick((t) => t + 1);
    }
  };
  return (
    <div className="lib-linked-uses">
      <h4 className="lib-linked-title">{phrase("Linked in this assembly")}</h4>
      <ul className="lib-linked-list" aria-label={phrase("Linked documents")}>
        {uses.map((u) => {
          const vs = versions[u.document];
          const list = Array.isArray(vs) ? vs : [];
          const latest = latestVersion(list);
          const current = u.versions.length === 1 ? u.versions[0].version : undefined;
          const behind = !!latest && u.versions.some((x) => x.version !== latest.id);
          return (
            <li key={u.document} className="lib-linked-row" data-linked-doc={u.name} data-linked-version={current ?? "mixed"}>
              <span className="lib-family-name ui-truncate">{u.name} · {plural(u.instances.length, "instance", "instances")}</span>
              {vs === "none" ? (
                <span className="lib-warn">{phrase("You don't have access to this document.")}</span>
              ) : (
                <div className="lib-linked-actions">
                  <Select size={24} aria-label={`Version of ${u.name}`} value={current === undefined ? "__mixed" : current ?? WORKSPACE} disabled={!!ctx.readOnlyReason || !vs}
                    onValueChange={(v) => v !== "__mixed" && move(u.document, v === WORKSPACE ? null : v, u.name)}
                    options={[
                      ...(current === undefined ? [{ value: "__mixed", label: "Several versions" }] : []),
                      ...list.slice().sort((a, b) => b.created_at - a.created_at).map((v) => ({ value: v.id, label: versionLabel(list, v.id) })),
                      { value: WORKSPACE, label: versionLabel([], null) },
                    ]} />
                  <Button type="button" size="sm" variant="secondary" icon={RefreshCw} {...offWhen(ctx.readOnlyReason ?? (!latest ? "It has no versions" : !behind ? "Already on the latest version" : null))}
                    onClick={() => latest && move(u.document, latest.id, u.name)}>{phrase("Update to latest")}</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
