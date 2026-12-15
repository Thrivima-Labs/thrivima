/**
 * The in-context island at the top of the Component canvas (R6): which
 * assembly the Component is being edited in, whether the captured references
 * are out of date, Update context, and leaving it. Components with contexts
 * that are not shown get a quiet chip to show one again.
 */
import { phrase } from "../../i18n";
import { Boxes, ChevronDown, LogOut, RefreshCw, Trash2 } from "lucide-react";
import { Button, Menu, Spinner, type MenuItem } from "../../ui";
import { VIEW_ONLY, why } from "../disabled";
import type { StudioContextApi } from "./useStudioContext";
import "./r6.css";

interface Props {
  ctx: StudioContextApi;
  readOnly: boolean;
  /** Why Update is off in local mode (no kernel to rebuild the other parts). */
  localReason?: string | null;
  onUpdate(): void;
  onDelete(id: string): void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function ContextChip({ ctx, readOnly, localReason, onUpdate, onDelete }: Props) {
  const entries = Object.entries(ctx.all);
  if (!entries.length) return null;
  const c = ctx.context;
  const menu = (): MenuItem[] => [
    ...entries.map(([id, x]): MenuItem => ({
      kind: "radio", id: `ctx.${id}`, group: "ctx", value: id, checked: ctx.id === id,
      label: `${x.name}${x.instance ? "" : " (new part)"} · ${plural(Object.keys(x.refs ?? {}).length, "reference", "references")}`,
      onSelect: () => ctx.show(id),
    })),
    { kind: "separator" },
    { id: "ctx.hide", label: "Hide assembly overlay", icon: LogOut, onSelect: () => ctx.show(null), ...why(c ? null : "No assembly overlay is shown.") },
    {
      id: "ctx.delete", label: "Remove assembly reference", icon: Trash2, danger: true,
      onSelect: () => {
        if (ctx.id) onDelete(ctx.id);
      },
      ...why(readOnly ? VIEW_ONLY : !c ? "Show an assembly reference first." : Object.keys(c.refs ?? {}).length ? "Features still use its references: remove those first." : null),
    },
  ];
  if (!c) {
    return (
      <div className="ps-r6-ctx is-off" role="region" aria-label={phrase("Assembly reference")}>
        <Menu label="Assembly references" items={menu} trigger={<Button size="sm" variant="ghost"><Boxes size={14} aria-hidden="true" /> {phrase("Assembly ref")} <ChevronDown size={14} aria-hidden="true" /></Button>} />
      </div>
    );
  }
  const refs = Object.keys(c.refs ?? {}).length;
  const updateReason = readOnly ? VIEW_ONLY : localReason ?? (ctx.loading ? "Still loading the other parts." : null);
  return (
    <div className={`ps-r6-ctx${ctx.stale ? " is-stale" : ""}`} role="region" aria-label={phrase("Assembly reference")} data-stale={ctx.staleWhy || undefined}>
      <Boxes size={16} aria-hidden="true" />
      <span className="ps-r6-ctx-text">
        {phrase("Assembly ref:")} <b>{c.name}</b>
        <span className="ps-r6-ctx-sub">
          {plural(c.instances.length, "neighbour", "neighbours")} · {plural(refs, "reference", "references")}
          {ctx.loading ? " · loading…" : ctx.stale ? " · out of date" : " · synced"}
        </span>
      </span>
      {ctx.loading && <Spinner size={12} label="Loading neighbouring parts" />}
      <Button size="sm" variant={ctx.stale ? "primary" : "secondary"} {...why(updateReason)} onClick={onUpdate}>
        <RefreshCw size={14} aria-hidden="true" /> {phrase("Sync references")}
      </Button>
      <Menu label="Assembly reference options" align="end" items={menu} trigger={<Button size="sm" variant="ghost" aria-label={phrase("Assembly reference options")}><ChevronDown size={14} aria-hidden="true" /></Button>} />
    </div>
  );
}
