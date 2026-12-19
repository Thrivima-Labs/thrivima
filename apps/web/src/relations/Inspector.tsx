/**
 * The Relationships view's right-hand panel: what is selected, and what can
 * be done about it from here.
 * - An element: its variables (edit them), what it reads and what reads it,
 *   its Scaffold mark, its warnings; Open, Focus.
 * - A link: what it reads (live, a branch, a version), change it (Update to
 *   latest, pin another version, follow the main branch), where it is kept,
 *   and its warning with a waiver.
 * - A variable: its expression (edit it), where it is used, what it rebuilds.
 * - Nothing: the document's checks.
 */
import { phrase } from "../i18n";
import { ArrowRight, ArrowUpCircle, ChevronDown, ChevronRight, Crosshair, ExternalLink, Flag, Focus, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rulesActive, RULE_WORDS, type RelEdge, type RelGraph, type RelIssue, type RelNode, type VariableTrace } from "@graphicad/ai-core";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import { Badge, Button, IconButton, Input, Select, toast } from "../ui";
import { useRoute } from "../shell/router";
import { repinEdge, setScaffold, setVariable, waive } from "./actions";
import type { LinkedInfo } from "./data";
import { VarRow } from "./VarRow";
import { EDGE_WORDS, kindIconOf, NODE_WORDS, versionLabel } from "./words";

export type Selection = { type: "node"; id: string } | { type: "edge"; id: string } | { type: "var"; name: string; tab?: string };

type Values = Record<string, Record<string, { value?: number; dim?: string; error?: string }>>;

interface Props {
  session: DocSession;
  doc: Document;
  graph: RelGraph;
  shown?: RelGraph;
  expanded?: ReadonlySet<string>;
  onToggleExpand?: (id: string) => void;
  canExpand?: (n: RelNode) => boolean;
  realEdgeId?: (id: string) => string;
  issues: RelIssue[];
  values: Values;
  linked: Record<string, LinkedInfo>;
  server: boolean;
  usedByKnown: boolean;
  readOnly: boolean;
  reason?: string;
  selection: Selection | null;
  pathTo: string | null;
  trace: VariableTrace | null;
  focus: string | null;
  onSelect: (s: Selection | null) => void;
  onFocus: (id: string | null) => void;
  onOpenTab: (id: string) => void;
  onVariableChanged: (name: string, tab?: string) => void;
  onRefresh: () => void;
  /** A phone: the panel is a sheet over the list, closed by clearing the selection. */
  onClose?: () => void;
}

export function Inspector(p: Props) {
  const s = p.selection;
  const node = s?.type === "node" ? (p.graph.nodes.find((n) => n.id === s.id) ?? p.shown?.nodes.find((n) => n.id === s.id)) : undefined;
  const edge = s?.type === "edge" ? p.graph.edges.find((e) => e.id === s.id) : undefined;
  return (
    <aside className="rel-inspector" aria-label={phrase("Details")}>
      {p.onClose && (
        <div className="rel-inspector-bar">
          <IconButton label="Close details" icon={X} size={28} onClick={p.onClose} />
        </div>
      )}
      {node ? <NodePanel {...p} node={node} /> : edge ? <EdgePanel {...p} edge={edge} /> : p.trace ? <VariablePanel {...p} trace={p.trace} /> : <Overview {...p} />}
    </aside>
  );
}

const nameOf = (g: RelGraph, id: string, shown?: RelGraph) => g.nodes.find((n) => n.id === id)?.name ?? shown?.nodes.find((n) => n.id === id)?.name ?? id;

function LinkRow({ p, e, other }: { p: Props; e: RelEdge; other: string }) {
  const rid = p.realEdgeId?.(e.id) ?? e.id;
  const open = p.issues.filter((i) => i.edge === rid && !i.waived && i.level !== "info");
  const tone = e.status === "broken" ? "danger" : e.status !== "ok" || open.length ? "warning" : "neutral";
  return (
    <li>
      <button type="button" className="rel-row" onClick={() => p.onSelect({ type: "edge", id: rid })}>
        <span className="rel-row-main">
          <span className="rel-row-name">{nameOf(p.graph, other, p.shown)}</span>
          <span className="rel-row-sub">
            {EDGE_WORDS[e.kind]}
            {e.holders.length > 1 ? ` · ${e.holders.length} places` : ""}
            {e.names?.length ? ` · ${e.names.slice(0, 4).join(", ")}${e.names.length > 4 ? "…" : ""}` : ""}
          </span>
        </span>
        {e.version.mode !== "live" && <Badge tone={tone === "neutral" ? "accent" : tone}>{versionLabel(e, true)}</Badge>}
        {e.version.mode === "live" && tone !== "neutral" && <Badge tone={tone}>{e.status === "ok" ? open[0]?.rule : e.status}</Badge>}
      </button>
    </li>
  );
}

function IssueList({ p, list }: { p: Props; list: RelIssue[] }) {
  if (!list.length) return null;
  return (
    <ul className="rel-issues">
      {list.map((i) => (
        <li key={i.id} className={`lvl-${i.level}${i.waived ? " is-waived" : ""}`}>
          <button type="button" className="rel-row" onClick={() => (i.edge ? p.onSelect({ type: "edge", id: i.edge }) : i.node ? p.onSelect({ type: "node", id: i.node }) : undefined)}>
            <span className="rel-row-main">
              <span className="rel-row-name">{RULE_WORDS[i.rule]}{i.waived ? " (waived)" : ""}</span>
              <span className="rel-row-sub">{i.waived ? `${i.message} Waived: ${i.waived.reason}` : i.message}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- an element

function NodePanel(p: Props & { node: RelNode }) {
  const n = p.node;
  const [route, go] = useRoute();
  const inGraph = p.graph.nodes.some((x) => x.id === n.id);
  const edgePool = inGraph ? p.graph.edges : (p.shown?.edges ?? []).filter((e) => !e.id.startsWith("in:") && !e.id.startsWith("partof:"));
  const ins = edgePool.filter((e) => e.to === n.id);
  const outs = edgePool.filter((e) => e.from === n.id);
  const issues = p.issues.filter((i) => i.node === n.id || (i.edge && ins.some((e) => (p.realEdgeId?.(e.id) ?? e.id) === i.edge)));
  const own = n.kind === "variables" ? (p.doc.variables ?? {}) : (n.vars?.owns ?? {});
  const scope = n.kind === "variables" ? own : { ...(p.doc.variables ?? {}), ...own };
  const tab = n.kind === "part_studio" ? n.tab : undefined;
  const info = n.document ? p.linked[n.document] : undefined;
  const other = p.pathTo ? p.graph.nodes.find((x) => x.id === p.pathTo) : undefined;
  void route;
  return (
    <div className="rel-panel">
      <header className="rel-panel-head">
        <span className="rel-node-icon">{kindIconOf(n)}</span>
        <span>
          <span className="rel-panel-title">{n.name}</span>
          <span className="rel-panel-sub">
            {NODE_WORDS[n.kind]} · {n.detail}
          </span>
        </span>
      </header>
      {other && <p className="rel-note">{phrase("Showing every path between")} {n.name} {phrase("and")} {other.name}. {phrase("Esc clears it.")}</p>}
      <div className="rel-actions">
        {n.tab && <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => p.onOpenTab(n.tab!)}>{phrase("Open")}</Button>}
        {n.document && <Button size="sm" variant="secondary" icon={ExternalLink} onClick={() => go(`d/${encodeURIComponent(n.document!)}/main`)}>{phrase("Open document")}</Button>}
        <Button size="sm" variant="secondary" icon={Focus} onClick={() => p.onFocus(p.focus === n.id ? null : n.id)}>{p.focus === n.id ? phrase("Show everything") : phrase("Focus on its lineage")}</Button>
        {p.canExpand?.(n) && p.onToggleExpand && (
          <Button size="sm" variant="secondary" icon={p.expanded?.has(n.id) ? ChevronDown : ChevronRight} onClick={() => p.onToggleExpand!(n.id)}>
            {p.expanded?.has(n.id) ? phrase("Collapse") : phrase("Expand")}
          </Button>
        )}
        {n.kind === "part_studio" && n.tab && (
          <Button
            size="sm"
            variant={n.scaffold ? "secondary" : n.scaffoldSuggested ? "primary" : "secondary"}
            icon={Flag}
            disabled={p.readOnly}
            disabledReason={p.reason ?? ""}
            onClick={() => setScaffold(p.session, n.tab!, !n.scaffold)}
          >
            {n.scaffold ? phrase("Not a Scaffold") : phrase("Mark as Scaffold")}
          </Button>
        )}
      </div>
      {n.scaffoldSuggested && !n.scaffold && <p className="rel-note">{phrase("It only feeds other Components through Derived: it works as a Scaffold. Marking it turns on the top-down checks.")}</p>}

      {(n.kind === "variables" || n.kind === "part_studio") && (
        <section className="rel-sec">
          <h3>{n.kind === "variables" ? phrase("Variables") : phrase("Its own variables")}</h3>
          {Object.keys(own).length === 0 && <p className="rel-hint">{phrase("None.")}</p>}
          {Object.keys(own)
            .sort((a, b) => a.localeCompare(b))
            .map((name) => (
              <VarRow
                key={name}
                name={name}
                tab={tab}
                expr={own[name]}
                value={p.values[tab ?? ""]?.[name]}
                scope={scope}
                lengthUnit={p.doc.units || "mm"}
                readOnly={p.readOnly}
                selected={false}
                onSelect={() => undefined}
                onSet={(e) => setVariable(p.session, name, e, tab) && p.onVariableChanged(name, tab)}
              />
            ))}
          {!p.readOnly && <AddVariable existing={Object.keys(scope)} onAdd={(name, e) => setVariable(p.session, name, e, tab) && p.onVariableChanged(name, tab)} />}
          {n.vars && n.vars.reads.length > 0 && (
            <>
              <h4>{phrase("Reads from the document")}</h4>
              <div className="rel-chips">
                {n.vars.reads.map((r) => (
                  <button key={r.name} type="button" className="rel-chip is-link mono" onClick={() => p.onSelect({ type: "var", name: r.name })} title={`${r.uses} ${r.uses === 1 ? "use" : "uses"}`}>
                    {r.name}
                  </button>
                ))}
              </div>
            </>
          )}
          {n.vars && n.vars.overrides.length > 0 && (
            <>
              <h4>{phrase("Configurations change")}</h4>
              <ul className="rel-plain">
                {n.vars.overrides.map((o) => (
                  <li key={`${o.configuration}/${o.name}`} className="mono">
                    {o.name} = {o.expr} <span className="rel-row-sub">in {o.configuration}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {n.vars && n.vars.shadows.length > 0 && <p className="rel-note is-warn">{phrase("Its own")} {n.vars.shadows.join(", ")} {phrase("takes the place of the document's variable of the same name in this Component.")}</p>}
          {n.parts && n.parts.length > 0 && (
            <>
              <h4>{phrase("Named parts")}</h4>
              <p className="rel-hint">{n.parts.join(", ")}</p>
            </>
          )}
        </section>
      )}

      {info && <LinkedDocInfo p={p} node={n} info={info} />}

      {ins.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("Reads from")}</h3>
          <ul className="rel-rows">{ins.map((e) => <LinkRow key={e.id} p={p} e={e} other={e.from} />)}</ul>
        </section>
      )}
      {outs.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("Feeds")}</h3>
          <ul className="rel-rows">{outs.map((e) => <LinkRow key={e.id} p={p} e={e} other={e.to} />)}</ul>
        </section>
      )}
      {issues.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("To check")}</h3>
          <IssueList p={p} list={issues} />
        </section>
      )}
    </div>
  );
}

function AddVariable({ existing, onAdd }: { existing: string[]; onAdd: (name: string, expr: string) => void }) {
  const [name, setName] = useState("");
  const [expr, setExpr] = useState("");
  const bad = name && (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || existing.includes(name));
  return (
    <form
      className="rel-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name || bad || !expr.trim()) return;
        onAdd(name, expr.trim());
        setName("");
        setExpr("");
      }}
    >
      <Input size={24} className="mono" aria-label={phrase("New variable name")} placeholder={phrase("name")} value={name} invalid={!!bad} onChange={(e) => setName(e.target.value)} />
      <Input size={24} className="mono" aria-label={phrase("New variable expression")} placeholder="10 mm" value={expr} onChange={(e) => setExpr(e.target.value)} />
      <Button size="sm" variant="secondary" type="submit" disabled={!name || !!bad || !expr.trim()} disabledReason={bad ? "Use a new name: letters, digits and _." : "Type a name and a value."}>
        {phrase("Add")}
      </Button>
    </form>
  );
}

/** Another document as this one uses it: versions in use, the latest, and what its variables change between them. */
function LinkedDocInfo({ p, node, info }: { p: Props; node: RelNode; info: LinkedInfo }) {
  const used = p.graph.edges.filter((e) => e.from === node.id);
  const pins = [...new Set(used.map((e) => (e.version.mode === "pinned" ? e.version.version! : "")))];
  const latest = info.latest;
  const after = latest ? info.variablesAt[latest.id] : undefined;
  return (
    <section className="rel-sec">
      <h3>{phrase("Versions in use")}</h3>
      {info.error && <p className="rel-note is-warn">{info.error}</p>}
      <ul className="rel-plain">
        {pins.map((v) => {
          const name = v ? (info.versions?.find((x) => x.id === v)?.name ?? "a version no longer listed") : "Main branch (follows it)";
          const before = info.variablesAt[v];
          const diff = before && after && v && latest && v !== latest.id ? Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]) : [];
          return (
            <li key={v || "main"}>
              <strong>{name}</strong>
              {latest && v && v !== latest.id && <span className="rel-row-sub"> · latest is {latest.name}</span>}
              {diff.length > 0 && (
                <ul className="rel-diff">
                  {diff.map((k) => (
                    <li key={k} className="mono">
                      {k}: {before[k] ?? "(none)"}<ArrowRight size={10} aria-hidden="true" className="rel-arrow" />{after![k] ?? "(removed)"}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {after && Object.keys(after).length > 0 && (
        <>
          <h4>{phrase("Its document variables")}{latest ? ` (${latest.name})` : ""}</h4>
          <ul className="rel-plain">
            {Object.entries(after).map(([k, v]) => (
              <li key={k} className="mono">
                {k} = {v}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- a link

function EdgePanel(p: Props & { edge: RelEdge }) {
  const e = p.edge;
  const from = p.graph.nodes.find((n) => n.id === e.from);
  const to = p.graph.nodes.find((n) => n.id === e.to);
  const issues = p.issues.filter((i) => i.edge === e.id);
  const docId = from?.document;
  const info = docId ? p.linked[docId] : undefined;
  const editable = (e.kind === "instance" || e.kind === "subassembly" || e.kind === "derived") && e.version.mode !== "live" && !!docId;
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setProblem(null), [e.id]);

  const change = async (target: string | null) => {
    setBusy(phrase("Checking that version…"));
    setProblem(null);
    const vName = target && !target.startsWith("branch:") ? info?.versions?.find((v) => v.id === target)?.name : undefined;
    const r = await repinEdge(p.session, e, target, { document: from?.name ?? "Linked document", version: vName });
    setBusy(null);
    if (!r.ok) return setProblem(r.message ?? "The change was not saved.");
    toast({ tone: "success", title: phrase("Link updated"), description: r.message, action: { label: "Undo", run: () => p.session.undo() } });
    p.onRefresh();
  };
  const current = e.version.mode === "pinned" ? e.version.version! : e.version.mode === "branch" ? `branch:${e.version.branch}` : "__main";
  const options = [
    { value: "__main", label: "Main branch (follows every change)" },
    ...(e.kind !== "derived" ? (info?.branches ?? []).filter((b) => b !== "main").map((b) => ({ value: `branch:${b}`, label: `Branch ${b} (follows it)` })) : []),
    ...[...(info?.versions ?? [])].sort((a, b) => b.created_at - a.created_at).map((v) => ({ value: v.id, label: info?.latest?.id === v.id ? `${v.name} (latest)` : v.name })),
  ];
  if (current !== "__main" && !options.some((o) => o.value === current)) options.push({ value: current, label: versionLabel(e) });

  return (
    <div className="rel-panel">
      <header className="rel-panel-head">
        <span>
          <span className="rel-panel-title">{EDGE_WORDS[e.kind]}</span>
          <span className="rel-panel-sub">
            <button type="button" className="rel-link" onClick={() => p.onSelect({ type: "node", id: e.from })}>{from?.name ?? e.from}</button>
            <ArrowRight size={12} aria-label="to" className="rel-arrow" />
            <button type="button" className="rel-link" onClick={() => p.onSelect({ type: "node", id: e.to })}>{to?.name ?? e.to}</button>
          </span>
        </span>
      </header>
      <section className="rel-sec">
        <h3>{phrase("Reads")}</h3>
        <p className="rel-version">
          <strong>{versionLabel(e)}</strong>
          {e.status === "newer" && <Badge tone="warning">{e.latest?.name} {phrase("is newer")}</Badge>}
          {e.status === "stale" && <Badge tone="warning">{phrase("stale")}</Badge>}
          {e.status === "broken" && <Badge tone="danger">{phrase("broken")}</Badge>}
        </p>
        {e.note && <p className="rel-hint">{e.note}.</p>}
        {e.configurations?.length ? <p className="rel-hint">{phrase("Configuration")}: {e.configurations.join(", ")}</p> : null}
        {e.names?.length ? (
          <div className="rel-chips">
            {e.names.map((n) => (
              <button key={n} type="button" className="rel-chip is-link mono" onClick={() => p.onSelect({ type: "var", name: n })}>
                {n}
              </button>
            ))}
          </div>
        ) : null}
        {editable && (
          <div className="rel-repin">
            {e.status === "newer" && e.latest && (
              <Button size="sm" variant="primary" icon={ArrowUpCircle} loading={!!busy} disabled={p.readOnly} disabledReason={p.reason ?? ""} onClick={() => void change(e.latest!.id)}>
                {phrase("Update to")} {e.latest.name}
              </Button>
            )}
            <Select
              aria-label={phrase("Version this link reads")}
              value={current}
              disabled={p.readOnly || !!busy || !info?.versions}
              onValueChange={(v) => v !== current && void change(v === "__main" ? null : v)}
              options={options}
            />
            {busy && <p className="rel-hint">{busy}</p>}
            {problem && <p className="rel-note is-warn">{problem}</p>}
            {!info?.versions && <p className="rel-hint">{p.server ? phrase("Reading its versions…") : phrase("Versions of other documents need a Thrivima server.")}</p>}
          </div>
        )}
        {e.kind === "context" && <p className="rel-hint">{phrase("Open the Component and choose Update context to capture the assembly again.")}</p>}
      </section>
      {e.holders.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("Where it is kept")}</h3>
          <ul className="rel-rows">
            {e.holders.map((h) => (
              <li key={`${h.tab}:${h.id}`}>
                <button type="button" className="rel-row" onClick={() => p.doc.tabs[h.tab] && p.onOpenTab(h.tab)} disabled={!p.doc.tabs[h.tab]}>
                  <span className="rel-row-main">
                    <span className="rel-row-name">{h.name}</span>
                    <span className="rel-row-sub">
                      {h.kind === "feature" ? "feature" : h.kind === "instance" ? "instance" : h.kind === "view" ? "view" : h.kind === "context" ? "context" : "setting"} in {p.doc.tabs[h.tab]?.name ?? "another document"}
                    </span>
                  </span>
                  <Crosshair size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {issues.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("To check")}</h3>
          <IssueList p={p} list={issues} />
          {issues.some((i) => ["upward", "sideways", "skip", "newer", "stale"].includes(i.rule)) && <Waiver p={p} edge={e} waived={issues.find((i) => i.waived)?.waived?.reason ?? null} />}
        </section>
      )}
    </div>
  );
}

function Waiver({ p, edge, waived }: { p: Props; edge: RelEdge; waived: string | null }) {
  const [reason, setReason] = useState("");
  if (waived)
    return (
      <Button size="sm" variant="secondary" disabled={p.readOnly} disabledReason={p.reason ?? ""} onClick={() => waive(p.session, edge, null)}>
        {phrase("Remove the waiver")}
      </Button>
    );
  return (
    <form
      className="rel-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim() && waive(p.session, edge, reason.trim())) setReason("");
      }}
    >
      <Input size={24} aria-label={phrase("Why this link is fine")} placeholder={phrase("Why it is fine")} value={reason} disabled={p.readOnly} onChange={(e) => setReason(e.target.value)} />
      <Button size="sm" variant="secondary" type="submit" icon={ShieldCheck} disabled={p.readOnly || !reason.trim()} disabledReason={p.reason ?? "Say why first."}>
        {phrase("Waive")}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------- a variable

function VariablePanel(p: Props & { trace: VariableTrace }) {
  const t = p.trace;
  const byTab = useMemo(() => {
    const m = new Map<string, typeof t.uses>();
    for (const u of t.uses) (m.get(u.tab ?? "") ?? m.set(u.tab ?? "", []).get(u.tab ?? "")!).push(u);
    return [...m];
  }, [t]);
  const scope = t.tab ? { ...(p.doc.variables ?? {}), ...((p.doc.tabs[t.tab]?.kind as { variables?: Record<string, string> }).variables ?? {}) } : (p.doc.variables ?? {});
  return (
    <div className="rel-panel">
      <header className="rel-panel-head">
        <span>
          <span className="rel-panel-title mono">{t.name}</span>
          <span className="rel-panel-sub">{t.tab ? `${phrase("Variable of")} ${p.doc.tabs[t.tab]?.name ?? "a Component"}` : phrase("Document variable")}</span>
        </span>
      </header>
      {t.expr != null && (
        <VarRow
          name={t.name}
          tab={t.tab}
          expr={t.expr}
          value={p.values[t.tab ?? ""]?.[t.name]}
          scope={scope}
          lengthUnit={p.doc.units || "mm"}
          readOnly={p.readOnly}
          selected
          onSelect={() => undefined}
          onSet={(e) => setVariable(p.session, t.name, e, t.tab) && p.onVariableChanged(t.name, t.tab)}
        />
      )}
      <p className="rel-reach">
        <strong>{t.summary.charAt(0).toUpperCase() + t.summary.slice(1)}</strong>
      </p>
      <section className="rel-sec">
        <h3>{phrase("Used in")}</h3>
        {byTab.length === 0 && <p className="rel-hint">{phrase("Nothing names it yet.")}</p>}
        {byTab.map(([tab, uses]) => (
          <div key={tab || "doc"} className="rel-uses">
            {tab ? (
              <button type="button" className="rel-link" onClick={() => p.onOpenTab(tab)}>
                {p.doc.tabs[tab]?.name ?? tab}
              </button>
            ) : (
              <span className="rel-row-sub">{phrase("Document variables")}</span>
            )}
            <span className="rel-row-sub"> · {uses.map((u) => u.label).join(", ")}</span>
          </div>
        ))}
      </section>
      {t.reach.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("Rebuilds")}</h3>
          <ul className="rel-rows">
            {t.reach.map((id) => (
              <li key={id}>
                <button type="button" className="rel-row" onClick={() => p.onSelect({ type: "node", id })}>
                  <span className="rel-row-main">
                    <span className="rel-row-name">{nameOf(p.graph, id)}</span>
                    <span className="rel-row-sub">{t.direct.includes(id) ? "uses it directly" : "through its links"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- nothing selected

function Overview(p: Props) {
  const open = p.issues.filter((i) => !i.waived && i.level !== "info");
  const info = p.issues.filter((i) => i.waived || i.level === "info");
  const scaffolds = p.graph.nodes.filter((n) => n.scaffold);
  const suggested = p.graph.nodes.filter((n) => n.scaffoldSuggested);
  return (
    <div className="rel-panel">
      <header className="rel-panel-head">
        <span>
          <span className="rel-panel-title">{p.doc.name || phrase("This document")}</span>
          <span className="rel-panel-sub">{phrase("Pick an element, a link or a variable.")}</span>
        </span>
      </header>
      <UpdateAll {...p} />
      <section className="rel-sec">
        <h3>{phrase("Top-down checks")}</h3>
        {rulesActive(p.graph) ? (
          <p className="rel-hint">
            {phrase("On:")} {scaffolds.map((n) => n.name).join(", ")} {scaffolds.length === 1 ? phrase("is a Scaffold") : phrase("are Scaffolds")}. {phrase("Data should flow down only, with no sideways links and no skipped levels.")}
          </p>
        ) : (
          <p className="rel-hint">
            {phrase("Off until a Component is marked as a Scaffold.")}
            {suggested.length > 0 && (
              <>
                {" "}
                {phrase("Candidates:")}{" "}
                {suggested.map((n, i) => (
                  <span key={n.id}>
                    {i ? ", " : ""}
                    <button type="button" className="rel-link" onClick={() => p.onSelect({ type: "node", id: n.id })}>
                      {n.name}
                    </button>
                  </span>
                ))}
                .
              </>
            )}
          </p>
        )}
      </section>
      <section className="rel-sec">
        <h3>{phrase("To check")} ({open.length})</h3>
        {open.length === 0 && <p className="rel-hint">{phrase("Every link is up to date and follows the rules.")}</p>}
        <IssueList p={p} list={open} />
      </section>
      {info.length > 0 && (
        <section className="rel-sec">
          <h3>{phrase("For information")} ({info.length})</h3>
          <IssueList p={p} list={info} />
        </section>
      )}
      {!p.server && <p className="rel-hint">{phrase("Links to other documents and who uses this one need a Thrivima server.")}</p>}
      {p.server && !p.usedByKnown && <p className="rel-hint">{phrase("This server does not list the documents that use this one yet.")}</p>}
    </div>
  );
}

/** Every link with a newer version, updated in one go (one Undo step per link, so a failing one leaves the rest done). */
function UpdateAll(p: Props) {
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const newer = p.graph.edges.filter((e) => e.status === "newer" && e.latest && (e.kind === "instance" || e.kind === "subassembly" || e.kind === "derived"));
  if (!newer.length && !problems.length) return null;
  const run = async () => {
    setBusy(true);
    const bad: string[] = [];
    let done = 0;
    for (const e of newer) {
      const from = p.graph.nodes.find((n) => n.id === e.from);
      const r = await repinEdge(p.session, e, e.latest!.id, { document: from?.name ?? "Linked document", version: e.latest!.name });
      if (r.ok) done++;
      else bad.push(`${from?.name ?? e.from} to ${p.graph.nodes.find((n) => n.id === e.to)?.name ?? e.to}: ${r.message}`);
    }
    setBusy(false);
    setProblems(bad);
    if (done) toast({ tone: bad.length ? "warning" : "success", title: `${done} ${done === 1 ? "link" : "links"} updated to their latest version`, description: bad.length ? `${bad.length} could not be updated.` : undefined });
    p.onRefresh();
  };
  return (
    <section className="rel-sec">
      {newer.length > 0 && (
        <>
          <p className="rel-note is-warn">
            {newer.length} {newer.length === 1 ? phrase("link reads an older version than the latest.") : phrase("links read an older version than the latest.")}
          </p>
          <div className="rel-actions">
            <Button size="sm" variant="primary" icon={ArrowUpCircle} loading={busy} disabled={p.readOnly} disabledReason={p.reason ?? ""} onClick={() => void run()}>
              {phrase("Update all to latest")}
            </Button>
          </div>
        </>
      )}
      {problems.length > 0 && (
        <ul className="rel-plain">
          {problems.map((m) => (
            <li key={m} className="rel-note is-warn">{m}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
