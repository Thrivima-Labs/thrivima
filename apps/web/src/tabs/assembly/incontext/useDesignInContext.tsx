/**
 * Iterations & variants in the assembly (design in context, ADR 0012): one
 * dock panel with the active variant at the top and the selected part's
 * iterations and configurations below, their commands for the palette and
 * agents, the instance menu entries, the highlights of a try-on or a blink,
 * and the blink status on the canvas.
 *
 * Editing a part against its neighbours is the R6 Edit in context
 * (inContext.ts), and captured neighbour geometry is R6's `ctx:` references;
 * this module only adds alternatives of parts and recipes of them.
 */
import { phrase } from "../../../i18n";
import { CircleAlert, Columns2, ExternalLink, GitFork, Layers, Plus, RotateCcw, Save, SlidersHorizontal, Table2, Trash2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Document, Op } from "../../../doc/types";
import type { RegenBody } from "../../../partstudio/regen";
import {
  Badge, Button, EmptyState, IconButton, Segmented, Select, Tooltip, useDock, useDockPanel, type Command, type IconComponent, type MenuItem,
} from "../../../ui";
import { offWhen } from "../../offWhen";
import type { Connector, Instance, M16, Mate } from "../model";
import { useIterations, type CardKind, type IterationCard } from "./useIterations";
import { useVariants, type VariantsApi } from "./useVariants";
import type { VariantPart } from "./variants";

export const ITERATIONS_PANEL = "assembly-iterations";

export interface DesignInContextArgs {
  doc: Document;
  asmTab: string;
  collections: Record<string, Record<string, unknown>>;
  instances: readonly Instance[];
  selected: readonly Instance[];
  readOnly: boolean;
  editReason: string | null;
  apply: (ops: Op[]) => unknown;
  bodyFor: (inst: Instance) => RegenBody | null | undefined;
  poseOf: (inst: Instance) => M16;
  connectors: Record<string, Connector>;
  mates: readonly Mate[];
  setTryOn: (parts: Record<string, VariantPart> | null) => void;
  setBlink: (parts: Record<string, VariantPart> | null) => void;
  onOpenTab?: (tab: string) => void;
  capture?: (ids: readonly string[]) => Promise<Blob | null>;
}

const KIND_ICON: Record<CardKind, IconComponent> = { iteration: Layers, configuration: SlidersHorizontal };
const KIND_LABEL: Record<CardKind, string> = { iteration: "Iterations", configuration: "Configurations" };

export function fitText(fit: IterationCard["fit"]): { text: string; tone: "success" | "warning" | "danger" | "neutral" } | null {
  if (fit === "checking") return { text: "Checking fit…", tone: "neutral" };
  if (!fit) return null;
  if (fit.clashes) return { text: `${fit.clashes} ${fit.clashes === 1 ? "clash" : "clashes"}`, tone: "danger" };
  if (fit.mates && fit.matesHeld < fit.mates) return { text: `${fit.matesHeld} of ${fit.mates} mates hold`, tone: "warning" };
  return { text: "Fits", tone: "success" };
}

export function useDesignInContext(a: DesignInContextArgs) {
  const dock = useDock();
  const open = dock.active === ITERATIONS_PANEL;
  const it = useIterations({ ...a, setTryOn: a.setTryOn });
  const vs = useVariants({ doc: a.doc, asmTab: a.asmTab, collections: a.collections, instances: a.instances, readOnly: a.readOnly, editReason: a.editReason, apply: a.apply, setPreview: a.setBlink });
  // A card is tried on only while its panel shows.
  useEffect(() => {
    if (!open) it.setTried(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const newIteration = () => {
    if (it.newIteration()) dock.open(ITERATIONS_PANEL);
  };

  useDockPanel(
    {
      id: ITERATIONS_PANEL, label: "Iterations & variants", icon: Layers, group: "tab", order: 25,
      description: "Try other iterations and configurations of a part in place, and switch the assembly between saved variants.",
      badge: () => (vs.modified ? 1 : null),
      badgeLabel: () => `The parts differ from variant ${vs.active?.name ?? ""}`,
      render: () => <IterationsPanelView it={it} vs={vs} readOnly={a.readOnly} onNewIteration={newIteration} onOpenTab={a.onOpenTab} />,
    },
    [it.cards, it.tried?.key, it.iterateReason, it.title, vs.variants, vs.active?.id, vs.modified, vs.compare?.id, a.readOnly],
  );

  const commands: Command[] = [
    {
      id: "assembly.iterations", label: "Iterations & variants", group: "panel", icon: Layers, shortcut: "I",
      keywords: ["iteration", "alternative", "configuration", "swap", "try", "variant", "design in context"],
      description: "Opens the panel with the selected part's iterations and configurations (hover one to try it on in place) and the assembly's variants",
      run: () => dock.toggle(ITERATIONS_PANEL),
    },
    {
      id: "assembly.newIteration", label: "New iteration", group: "feature", icon: GitFork, shortcut: "Alt+N", keywords: ["iteration", "fork", "alternative", "copy"],
      description: "Copies the selected part's Component as a new iteration (same body ids, so mates hold) and switches this assembly's instances of it to the copy",
      enabled: () => !it.iterateReason, disabledReason: () => it.iterateReason, run: newIteration,
    },
    {
      id: "assembly.variant.save", label: "Save parts as a variant", group: "feature", icon: Save, keywords: ["variant", "configuration", "build", "option", "recipe"],
      description: "Saves which iteration and configuration each part uses, and which are suppressed, as a named assembly variant",
      enabled: () => !vs.roReason, disabledReason: () => vs.roReason, run: () => vs.openSave(),
    },
    {
      id: "assembly.variant.manage", label: "Manage variants", group: "feature", icon: Table2, keywords: ["variant", "matrix", "table"],
      description: "Opens the variant matrix: parts down, variants across, each cell the part's iteration or configuration", run: () => vs.openMatrix(),
    },
    ...vs.variants.map((v): Command => ({
      id: `assembly.variant.use.${v.id}`, label: `Use variant ${v.name}`, group: "feature", icon: Layers, keywords: ["variant", "switch", v.name.toLowerCase()],
      description: `Switches every part to what variant ${v.name} says, in one step that Undo reverses`,
      enabled: () => !vs.roReason && vs.active?.id !== v.id, disabledReason: () => vs.roReason ?? (vs.active?.id === v.id ? "It is in use" : null), run: () => vs.switchTo(v),
    })),
    {
      id: "assembly.variant.compare", label: vs.blinking ? "Back to the active variant" : `Compare with ${vs.compare?.name ?? "another variant"}`, group: "view", icon: Columns2,
      keywords: ["variant", "compare", "blink", "diff"], description: "Shows the compared variant in place, with the parts that differ outlined (or hold B to blink)",
      enabled: () => !!vs.compare, disabledReason: () => (vs.compare ? null : "Save two variants first"), run: () => vs.setBlinking(!vs.blinking),
    },
  ];
  const commandDeps = [it.iterateReason, it.newIteration, vs.variants, vs.active?.id, vs.blinking, vs.compare?.id, vs.roReason];

  // The panel says why a part has no iterations, so "Iterations…" always opens it.
  const menuFor = (): MenuItem[] => [
    { label: "Iterations…", icon: Layers, shortcut: "I", onSelect: () => dock.open(ITERATIONS_PANEL) },
    { label: "New iteration", icon: GitFork, shortcut: "Alt+N", onSelect: newIteration, ...offWhen(it.iterateReason) },
  ];

  const highlights = useMemo(() => {
    const out: { refs: string[]; style: "select-2" | "error" }[] = [];
    // A part tried on that runs into a neighbour: both glow red.
    if (it.triedFit?.clashing.length) out.push({ refs: it.triedFit.clashing.map((id) => `body:${id}`), style: "error" });
    // Blinking to another variant: the parts that differ are outlined so the change is found at once.
    if (vs.blinking && vs.differing.length) out.push({ refs: vs.differing.map((id) => `body:${id}`), style: "select-2" });
    return out;
  }, [it.triedFit, vs.blinking, vs.differing]);

  const overlay = (
    <>
      {vs.blinking && vs.compare && (
        <div className="dt-blink" role="status">
          {phrase("Showing variant")} <strong>{vs.compare.name}</strong> · {vs.differing.length} {vs.differing.length === 1 ? "part differs" : "parts differ"} · release B to return
        </div>
      )}
      {vs.dialogs}
    </>
  );

  return { commands, commandDeps, menuFor, highlights, overlay, open: () => dock.open(ITERATIONS_PANEL), toggle: () => dock.toggle(ITERATIONS_PANEL), isOpen: open, iterateReason: it.iterateReason, newIteration, variants: vs };
}

// ------------------------------------------------------------------ the panel

interface ViewProps {
  it: ReturnType<typeof useIterations>;
  vs: VariantsApi;
  readOnly: boolean;
  onNewIteration: () => void;
  onOpenTab?: (tab: string) => void;
}

function IterationsPanelView({ it, vs, readOnly, onNewIteration, onOpenTab }: ViewProps) {
  return (
    <div className="dt-iter-panel">
      <VariantSection vs={vs} />
      <section className="dt-iter-section" aria-label={phrase("Iterations")}>
        <header className="dt-iter-head">
          <h3 className="ui-caption">{it.title ? `Iterations of ${it.title}` : "Iterations"}</h3>
          {!readOnly && (
            <Button size="sm" variant="secondary" icon={GitFork} shortcut="Alt+N" onClick={onNewIteration} {...offWhen(it.iterateReason)}>{phrase("New iteration")}</Button>
          )}
        </header>
        {it.cards.length ? (
          <CardList cards={it.cards} onTry={it.setTried} onKeep={it.keep} onOpenTab={onOpenTab} keepReason={readOnly ? vs.roReason : null} />
        ) : (
          <EmptyState size="sm" icon={Layers} title={it.first ? "No iterations here" : "Select a part"}
            description={it.first ? it.problem ?? "" : "Select a part in the view or the list to see its iterations and configurations, and try them on in place."} />
        )}
      </section>
    </div>
  );
}

function VariantSection({ vs }: { vs: VariantsApi }) {
  const NONE = "__none";
  return (
    <section className="dt-iter-section" aria-label={phrase("Variant")}>
      <header className="dt-iter-head">
        <h3 className="ui-caption">{phrase("Variant")}</h3>
        <span className="dt-iter-actions">
          <IconButton size={24} icon={Plus} label="Save parts as a new variant" onClick={vs.openSave} {...offWhen(vs.roReason)} />
          <IconButton size={24} icon={Table2} label="Manage variants" onClick={vs.openMatrix} />
          {vs.active && <IconButton size={24} icon={Trash2} label={`Delete variant ${vs.active.name}`} onClick={() => vs.active && vs.remove(vs.active)} {...offWhen(vs.roReason)} />}
        </span>
      </header>
      {vs.variants.length ? (
        <>
          <Select size={28} aria-label={phrase("Active variant")} className="dt-variant-select" disabled={!!vs.roReason} value={vs.active?.id ?? NONE}
            options={[...(vs.active ? [] : [{ value: NONE, label: "None in use" }]), ...vs.variants.map((v) => ({ value: v.id, label: v.name }))]}
            onValueChange={(id) => {
              const v = vs.variants.find((x) => x.id === id);
              if (v) vs.switchTo(v);
            }} />
          {vs.active && vs.modified && (
            <div className="dt-variant-changed" data-variant-modified="">
              <span>{phrase("The parts differ from")} {vs.active.name}.</span>
              <span className="dt-iter-actions">
                <Button size="sm" variant="secondary" icon={Save} onClick={vs.update} {...offWhen(vs.roReason)}>{phrase("Update")}</Button>
                <Button size="sm" variant="ghost" icon={RotateCcw} onClick={vs.revert} {...offWhen(vs.roReason)}>{phrase("Revert")}</Button>
              </span>
            </div>
          )}
          {vs.variants.length > 1 && vs.compare && (
            <div className="dt-variant-compare">
              <Select size={24} aria-label={phrase("Compare with")} value={vs.compare.id}
                options={vs.variants.filter((v) => v.id !== vs.active?.id).map((v) => ({ value: v.id, label: v.name }))} onValueChange={vs.setCompareId} />
              <Button size="sm" variant={vs.blinking ? "primary" : "ghost"} icon={Columns2} aria-pressed={vs.blinking} onClick={() => vs.setBlinking(!vs.blinking)}>
                {vs.blinking ? "Back" : "Compare"}
              </Button>
            </div>
          )}
          {vs.variants.length > 1 && <p className="dt-iter-note">{phrase("Hold B over the view to blink to the compared variant.")}</p>}
        </>
      ) : (
        <p className="dt-iter-note">{phrase("No variants yet. Set the parts the way you want them, then save them as a variant to switch between builds in one step.")}</p>
      )}
    </section>
  );
}

interface CardListProps {
  cards: IterationCard[];
  onTry: (card: IterationCard | null) => void;
  onKeep: (card: IterationCard) => void;
  onOpenTab?: (tab: string) => void;
  keepReason: string | null;
}

/** The cards: hover (or arrow keys) tries one on in place, click or Enter keeps it, Esc or leaving the list puts the part back. */
function CardList({ cards, onTry, onKeep, onOpenTab, keepReason }: CardListProps) {
  const kinds = useMemo(() => (["iteration", "configuration"] as const).filter((k) => cards.some((c) => c.kind === k)), [cards]);
  const [filter, setFilter] = useState<CardKind>(() => cards.find((c) => c.current)?.kind ?? "iteration");
  const shownKind = kinds.includes(filter) ? filter : (kinds[0] ?? "iteration");
  const shown = cards.filter((c) => c.kind === shownKind);
  const [active, setActive] = useState<string | null>(null);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const tryKey = (key: string | null) => {
    setActive(key);
    const card = key ? shown.find((c) => c.key === key) ?? null : null;
    onTry(card && !card.current && !card.problem ? card : null);
  };
  const keep = (c: IterationCard) => !c.current && !c.problem && !keepReason && onKeep(c);

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const i = shown.findIndex((c) => c.key === active);
    const go = (k: number) => {
      e.preventDefault();
      const card = shown[(k + shown.length) % shown.length];
      if (!card) return;
      tryKey(card.key);
      listRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(card.key)}"]`)?.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "ArrowDown" || e.key === "ArrowRight") go(i + 1);
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") go(i < 0 ? shown.length - 1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(shown.length - 1);
    else if (e.key === "Enter" && i >= 0) {
      e.preventDefault();
      keep(shown[i]);
    } else if (e.key === "Escape" && active) {
      e.preventDefault();
      e.stopPropagation();
      tryKey(null);
    }
  };

  const activeCard = shown.find((c) => c.key === active);
  const fitNow = activeCard ? fitText(activeCard.fit) : null;
  const announce = activeCard && !activeCard.current ? `${activeCard.label} tried on${fitNow ? `: ${fitNow.text}` : ""}` : "";

  return (
    <>
      {kinds.length > 1 && (
        <Segmented size={24} fullWidth aria-label={phrase("Show")} value={shownKind} onValueChange={(v) => { setFilter(v as CardKind); tryKey(null); }}
          options={kinds.map((k) => ({ value: k, label: KIND_LABEL[k], icon: KIND_ICON[k] }))} />
      )}
      <ul ref={listRef} className="dt-cards" role="listbox" aria-label={KIND_LABEL[shownKind]} tabIndex={0} data-trying={active ?? undefined}
        aria-activedescendant={active ? `${listId}-${active}` : undefined} onKeyDown={onKeyDown} onPointerLeave={() => tryKey(null)} onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) tryKey(null);
        }}>
        {shown.map((c) => {
          const fit = fitText(c.fit);
          const Icon = KIND_ICON[c.kind];
          return (
            <li key={c.key} id={`${listId}-${c.key}`} data-card={c.key} role="option" aria-selected={c.current} aria-disabled={c.problem ? true : undefined}
              className={`dt-card${c.current ? " is-current" : ""}${active === c.key ? " is-active" : ""}${c.problem ? " is-broken" : ""}`}
              onPointerEnter={() => tryKey(c.key)} onClick={() => keep(c)}>
              <span className="dt-card-thumb" aria-hidden="true">
                {c.thumb ? <img src={c.thumb} alt="" draggable={false} /> : <Icon size={20} strokeWidth={1.5} />}
              </span>
              <span className="dt-card-text">
                <span className="dt-card-label ui-truncate">{c.label}</span>
                {c.detail && <span className="dt-card-detail ui-truncate">{c.detail}</span>}
                <span className="dt-card-foot">
                  {c.current ? (
                    <Badge size="md" tone="success">{phrase("In use")}</Badge>
                  ) : c.problem ? (
                    <Tooltip content={c.problem}><span><Badge size="md" tone="danger" icon={CircleAlert}>{phrase("Can't use")}</Badge></span></Tooltip>
                  ) : fit ? (
                    <Badge size="md" tone={fit.tone}>{fit.text}</Badge>
                  ) : (
                    <span className="dt-card-hint">{phrase("Hover to try")}</span>
                  )}
                </span>
              </span>
              {c.tab && onOpenTab && (
                <IconButton className="dt-card-open" size={24} icon={ExternalLink} label={`Open ${c.label} in its Component`} onClick={(e) => { e.stopPropagation(); onOpenTab(c.tab!); }} />
              )}
            </li>
          );
        })}
      </ul>
      <p className="ui-sr-only" role="status" aria-live="polite">{announce}</p>
      {keepReason && <p className="dt-iter-note">{keepReason}</p>}
    </>
  );
}
