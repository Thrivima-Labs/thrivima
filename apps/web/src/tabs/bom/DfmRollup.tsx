/**
 * R7-I: the BOM-wide manufacturability roll-up ("12 parts, 2 fail"). Every
 * part the BOM lists that this document makes (purchased, library and
 * hardware parts are skipped, as in the BOM) is checked against its process
 * by its own Component on the server, one request per Component, and
 * gets a verdict; a row opens that Component's Manufacturability panel on
 * the part. It sits under the BOM table, like the cut list, because the BOM
 * already decides which lines are made parts (SolidWorks runs DFMXpress per
 * part; this is the assembly-level summary over them). Lazily loaded.
 */
import { phrase } from "../../i18n";
import { useEffect, useState } from "react";
import { CircleCheck, CircleX, Clock, Factory, RefreshCw, TriangleAlert } from "lucide-react";
import type { DfmReport } from "@graphicad/ai-core/src/dfm";
import { processLabel } from "@graphicad/ai-core/src/dfm";
import type { Document } from "../../doc/types";
import { serverRegen } from "../../partstudio/serverRegen";
import { openDfmPanel } from "../../partstudio/dfm/open";
import { Button, Collapsible, friendlyError, plural, Spinner } from "../../ui";
import type { RollupPart } from "./dfmRollupData";

interface Verdict { process: string; source: string; errors: number; warnings: number; stale: number; error?: string }

export default function DfmRollup({ doc, docId, branch, parts, skipped }: { doc: Document; docId: string; branch: string; parts: RollupPart[]; skipped: number }) {
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify([parts.map((p) => p.key), [...new Set(parts.map((p) => p.tab))].map((t) => doc.tabs[t]?.kind), doc.variables]);

  useEffect(() => {
    if (!parts.length) {
      setVerdicts({});
      setBusy(false);
      return;
    }
    let alive = true;
    const regen = serverRegen(docId, branch);
    const byGroup = new Map<string, { tab: string; configuration: string | null; list: RollupPart[] }>();
    for (const p of parts) {
      const gk = `${p.tab}\u0001${p.configuration ?? ""}`;
      const g = byGroup.get(gk);
      if (g) g.list.push(p);
      else byGroup.set(gk, { tab: p.tab, configuration: p.configuration, list: [p] });
    }
    setBusy(true);
    void Promise.all(
      [...byGroup.values()].map(({ tab, configuration, list }) =>
        regen.dfm!({ tab, ...(configuration ? { configuration } : {}), parts: list.map((p) => p.part), tier: "all" }).then(
          (raw) => {
            const r = raw as unknown as DfmReport;
            const out: Record<string, Verdict> = {};
            for (const p of list) {
              const plan = r.parts.find((x) => x.id === p.part);
              const rows = r.matrix.filter((m) => m.part === p.part);
              out[p.key] = {
                process: plan?.processes.map(processLabel).join(", ") ?? "",
                source: plan?.process_source === "guess" ? "suggested" : "declared",
                errors: rows.reduce((n, m) => n + m.errors, 0),
                warnings: rows.reduce((n, m) => n + m.warnings, 0),
                stale: rows.reduce((n, m) => n + m.stale, 0),
              };
            }
            return out;
          },
          (e) => Object.fromEntries(list.map((p) => [p.key, { process: "", source: "", errors: 0, warnings: 0, stale: 0, error: friendlyError(e) }])),
        ),
      ),
    ).then((all) => {
      if (!alive) return;
      setVerdicts(Object.assign({}, ...all));
      setBusy(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, branch, key, nonce]);

  const done = parts.filter((p) => verdicts[p.key]);
  const failing = done.filter((p) => verdicts[p.key].errors > 0 || verdicts[p.key].error).length;
  const warning = done.filter((p) => !verdicts[p.key].errors && verdicts[p.key].warnings > 0).length;
  const title = `Manufacturability · ${plural(parts.length, "part", "parts")}${done.length ? `, ${failing} fail${warning ? `, ${warning} with warnings` : ""}` : ""}`;
  return (
    <Collapsible className="dt-bom-dfm" title={title} icon={<Factory size={16} aria-hidden="true" />} defaultOpen
      actions={<Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => setNonce((n) => n + 1)} loading={busy}>{phrase("Check again")}</Button>}>
      {!parts.length ? (
        <p className="dt-bom-note">{phrase("No part here is made in this document's Components")}{skipped ? ` (${plural(skipped, "purchased, library or hardware line was", "purchased, library or hardware lines were")} skipped)` : ""}.</p>
      ) : (
        <table className="dt-bom-dfm-table" aria-label={phrase("Manufacturability of each part")}>
          <thead>
            <tr><th scope="col">{phrase("Part")}</th><th scope="col">{phrase("Process")}</th><th scope="col">{phrase("Verdict")}</th><th scope="col"><span className="ui-sr-only">{phrase("Open")}</span></th></tr>
          </thead>
          <tbody>
            {parts.map((p) => {
              const v = verdicts[p.key];
              const tone = !v ? "busy" : v.error || v.errors ? "error" : v.warnings ? "warning" : v.stale ? "stale" : "pass";
              const Icon = tone === "error" ? CircleX : tone === "warning" ? TriangleAlert : tone === "stale" ? Clock : CircleCheck;
              const text = !v ? "Checking…" : v.error ? v.error : v.errors || v.warnings ? [v.errors ? plural(v.errors, "error", "errors") : "", v.warnings ? plural(v.warnings, "warning", "warnings") : ""].filter(Boolean).join(", ") : v.stale ? "Not checked yet" : "Passes";
              return (
                <tr key={p.key}>
                  {/* check-ui-allow glyph-icon: "×2" is the part's quantity in text, as in the BOM, not an icon */}
                  <th scope="row">{p.name}{p.quantity > 1 && <span className="dt-bom-dfm-qty num"> ×{p.quantity}</span>}<span className="dt-bom-dfm-tab"> · {doc.tabs[p.tab]?.name}</span></th>
                  <td>{v ? `${v.process}${v.source === "suggested" ? " (suggested)" : ""}` : ""}</td>
                  <td className={`is-${tone}`}>{v ? <Icon size={14} aria-hidden="true" /> : <Spinner size={12} />} {text}</td>
                  <td><Button size="sm" variant="ghost" aria-label={`Open ${p.name} in Manufacturability`} onClick={() => openDfmPanel(p.tab, [p.part])}>{phrase("Open")}</Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {skipped > 0 && parts.length > 0 && <p className="dt-bom-note">{plural(skipped, "purchased, library or hardware line is", "purchased, library or hardware lines are")} not checked.</p>}
    </Collapsible>
  );
}
