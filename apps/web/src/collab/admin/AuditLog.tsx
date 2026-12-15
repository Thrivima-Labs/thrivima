/**
 * The audit log (plan 4.10 task 12): a table of recorded events, newest
 * first, narrowed by event, person and period, paged with "Show older", and
 * exported as CSV with the same filters.
 */
import { phrase } from "../../i18n";
import { Download, FilterX, History, ScrollText } from "lucide-react";
import { type Ref, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/http";
import { Avatar, Button, EmptyState, friendlyError, Select, Table, toast } from "../../ui";
import { RelTime, RowSkeletons } from "../bits";
import { presenceColor } from "../format";
import { PageHead } from "./parts";
import { actionText, actorText, type AuditEntry, type AuditFilters, auditQuery, AUDIT_ACTIONS, detailText, filtersActive, type Member, NO_FILTERS, PERIODS } from "./teamModel";

const PAGE = 50;
const ALL = "__all";

/** Downloads the log as CSV with these filters; the server sends every matching event. */
export function exportAuditCsv(org: { id: string; name: string }, f: AuditFilters = NO_FILTERS): void {
  const a = document.createElement("a");
  a.href = `/api/orgs/${encodeURIComponent(org.id)}/audit?${auditQuery(f, { now: Date.now(), csv: true })}`;
  a.download = `${org.name}-audit-log.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast({ title: "Audit log downloading", description: filtersActive(f) ? "A CSV file with the events that match your filters." : "A CSV file with every recorded event." });
}

export function AuditPage({ org, members, teams, headRef }: { org: { id: string; name: string }; members: Member[] | null; teams: readonly { id: string; name: string }[] | null; headRef: Ref<HTMLHeadingElement> }) {
  const [filters, setFilters] = useState<AuditFilters>(NO_FILTERS);
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Filters change faster than answers arrive: only the latest request may fill the table.
  const seq = useRef(0);
  const load = useCallback(
    async (f: AuditFilters, before?: number) => {
      const mine = ++seq.current;
      try {
        const page = await api<AuditEntry[]>("GET", `/orgs/${encodeURIComponent(org.id)}/audit?${auditQuery(f, { now: Date.now(), before, limit: PAGE })}`);
        if (mine !== seq.current) return;
        setRows((r) => (before != null && r ? [...r, ...page.filter((e) => !r.some((x) => x.id === e.id))] : page));
        setMore(page.length >= PAGE);
        setError(null);
      } catch (e) {
        if (mine !== seq.current) return;
        setError(friendlyError(e));
        setRows((r) => r ?? []);
      }
    },
    [org.id],
  );
  useEffect(() => {
    // Keep the old rows while the filtered ones load, so the table doesn't jump.
    void load(filters);
  }, [load, filters]);
  const set = <K extends keyof AuditFilters>(k: K, v: AuditFilters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const older = async () => {
    if (!rows?.length) return;
    setLoadingMore(true);
    await load(filters, Math.min(...rows.map((r) => r.id)));
    setLoadingMore(false);
  };
  const active = filtersActive(filters);
  const people = [...(members ?? [])].sort((a, b) => a.user.name.localeCompare(b.user.name));
  const names = new Map<string, string>([...(members ?? []).map((m) => [m.user.id, m.user.name] as const), ...(teams ?? []).map((t) => [t.id, t.name] as const)]);

  return (
    <>
      <PageHead
        ref={headRef}
        title={phrase("Audit log")}
        description="Sign-ins, sharing, exports and admin changes, newest first."
        actions={
          <Button variant="secondary" icon={Download} onClick={() => exportAuditCsv(org, filters)}>
            {phrase("Export CSV")}
          </Button>
        }
      />
      <section className="ad-section" aria-labelledby="ad-audit-h">
        <h2 id="ad-audit-h" className="ui-sr-only">
          {phrase("Events")}
        </h2>
        <div className="ad-filters" role="group" aria-label={phrase("Filter events")}>
          <Select
            className="ad-filter"
            aria-label={phrase("Event")}
            value={filters.action || ALL}
            onValueChange={(v) => set("action", v === ALL ? "" : v)}
            options={[{ value: ALL, label: "All events" }, ...AUDIT_ACTIONS.flatMap((g) => g.actions.map(([value, label]) => ({ value, label: `${label} · ${g.group}` })))]}
          />
          <Select
            className="ad-filter"
            aria-label={phrase("Person")}
            value={filters.actor || ALL}
            onValueChange={(v) => set("actor", v === ALL ? "" : v)}
            options={[{ value: ALL, label: "Everyone" }, ...people.map((m) => ({ value: m.user.id, label: m.user.name }))]}
          />
          <Select className="ad-filter" aria-label={phrase("Period")} value={filters.period} onValueChange={(v) => set("period", v as AuditFilters["period"])} options={PERIODS.map((p) => ({ value: p.value, label: p.label }))} />
          <Button variant="ghost" size="sm" icon={FilterX} onClick={() => setFilters(NO_FILTERS)} disabled={!active} disabledReason="No filters are set">
            {phrase("Clear filters")}
          </Button>
        </div>
        {error && (
          <p className="co-error" role="alert">
            {error}
          </p>
        )}
        {!rows ? (
          <RowSkeletons n={6} />
        ) : rows.length ? (
          <>
            <Table className="ad-audit" aria-label={phrase("Audit events")}>
              <thead>
                <tr>
                  <th>{phrase("When")}</th>
                  <th>{phrase("Who")}</th>
                  <th>{phrase("What")}</th>
                  <th>{phrase("About")}</th>
                  <th className="ad-col-ip">{phrase("From")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="ad-audit-row" data-action={r.action}>
                    <td className="ad-muted ad-nowrap">
                      <RelTime t={r.created_at} />
                    </td>
                    <td>
                      <span className="ad-person">
                        {r.actor_id && <Avatar name={r.actor_name ?? "?"} size={20} color={presenceColor(r.actor_id)} />}
                        <span className="ad-person-name">{actorText(r)}</span>
                      </span>
                    </td>
                    <td>{actionText(r.action)}</td>
                    <td className="ad-muted ad-ellipsis">{detailText(r, names)}</td>
                    <td className="ad-muted ad-mono ad-col-ip">{r.ip ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="ad-table-foot">
              <span className="ad-muted" aria-live="polite">
                {rows.length === 1 ? "1 event" : `${rows.length} events`}
                {more ? " so far" : ""}
              </span>
              {more && (
                <Button variant="secondary" size="sm" icon={History} loading={loadingMore} onClick={() => void older()}>
                  {phrase("Show older")}
                </Button>
              )}
            </div>
          </>
        ) : active ? (
          <EmptyState size="sm" icon={FilterX} title={phrase("No events match these filters")} description="Try a longer period, or another event or person." secondary={{ label: "Clear filters", icon: FilterX, onClick: () => setFilters(NO_FILTERS) }} />
        ) : (
          <EmptyState size="sm" icon={ScrollText} title={phrase("Nothing recorded yet")} description="Sign-ins, sharing, exports and admin changes appear here as they happen." />
        )}
      </section>
    </>
  );
}
