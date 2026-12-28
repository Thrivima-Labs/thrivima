/**
 * StudioRibbon: calm, tactile Jony Ive–inspired Section Ribbon for Part Studio.
 *
 * Renders the top quiet segmented pill bar of visible workspace sections
 * (Model, Sketch, Surface, 3D Print, Sheet Metal, Frame, Inspect, Custom)
 * and the grouped tool strip underneath. Every tile invokes the exact same
 * underlying CommandIndex (`feature.<kind>`, dock panel, or app command) as
 * the classic Intent Bar — zero functionality divergence across templates.
 */
import {
  Activity,
  Gauge,
  Layers,
  PanelTop,
  Plus,
  Ruler,
  Scale,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useMemo, useSyncExternalStore } from "react";
import { phrase, t } from "../i18n";
import {
  Badge,
  effectiveShortcut,
  runCommand,
  Tooltip,
  useDock,
  useDockStore,
  useKeymap,
  type Command,
  type DockStore,
  type ToolbarItem,
} from "../ui";
import { registry } from "../ui/commands/registry";
import { featureKindIcon } from "../ui/icons/cad/core";
import { featureClass, featureClassName } from "../ui/icons/featureClass";
import type { IconComponent } from "../ui/icons/types";
import {
  changeActiveSection,
  changeToolbarStyle,
  useScreenLayout,
  type LabelStyle,
  type RibbonPresetId,
  type RibbonSectionId,
} from "../ui/layout/screenLayout";
import {
  getRibbonSection,
  getRibbonSections,
  type RibbonGroupSpec,
  type RibbonSectionSpec,
  type RibbonToolSpec,
} from "../ui/layout/workspaceRibbon";
import { commandReason, needsKernel, type CommandIndex } from "./commands";
import { OFFLINE_MESSAGE } from "./regen";
import type { StripHint } from "./strip";
import "../ui/layout/ribbon.css";

/** A user-defined Custom Tool pinned into the ribbon's Custom section. */
export interface CustomRibbonTool {
  id: string;
  name: string;
  /** Optional React icon component or short glyph/emoji string. */
  icon?: IconComponent | string;
  description?: string;
  onRun: () => void;
}

export interface StudioRibbonProps {
  cmds: CommandIndex;
  local: boolean;
  readOnly: boolean;
  /** Optional inspection items (e.g., Manufacturability split button) placed at the trailing edge of the tab bar. */
  inspect?: ToolbarItem[];
  /** Optional next-step hint from Part Studio. */
  hint?: (StripHint & { run(): void; dismiss(): void; quiet?: boolean }) | null;
  /** User's pinned Custom Tools rendered in the Custom section (and reflected as a count badge). */
  customTools?: readonly CustomRibbonTool[];
  /** Opens the Custom Tools manager/builder from the Custom section. */
  onOpenCustomTools?: () => void;
  /** Opens Preferences → Layout directly from the ribbon utility button. */
  onOpenLayoutPreferences?: () => void;
  /** Optional trailing controls (e.g., Find tool) hosted in the top pill row. */
  trailing?: ReactNode;
  /** Optional controlled overrides (defaults to live ScreenLayout store). */
  preset?: RibbonPresetId;
  activeSection?: RibbonSectionId;
  labelStyle?: LabelStyle;
  visibleSections?: readonly RibbonSectionId[];
  onSectionChange?: (section: RibbonSectionId) => void;
}

/** Fully resolved ribbon tool ready to render or invoke. */
export interface ResolvedRibbonTool {
  id: string;
  label: string;
  commandLabel: string;
  icon: IconComponent;
  shortcut?: string;
  description?: string;
  disabled: boolean;
  disabledReason?: string;
  className: string;
  emphasis: "primary" | "default";
  isNext: boolean;
  onRun: () => void;
}

export interface ResolvedRibbonGroup {
  id: string;
  label: string;
  tools: ResolvedRibbonTool[];
}

const serverHint = () => t("toolbar.serverHint", { needs: t("common.needsServer") });

const PANEL_ALIASES: Readonly<Record<string, string>> = {
  mass: "mass-properties",
  "mass-properties": "mass",
};

const FALLBACK_ICONS: Readonly<Record<string, IconComponent>> = {
  "measure.selection": Ruler,
  "panel:section": Scissors,
  "panel:analysis": Activity,
  "panel:dfm": ShieldCheck,
  "panel:mass": Scale,
  "panel:mass-properties": Scale,
  "panel:fea": Gauge,
  "analysis.fea": Gauge,
  "sheet.flatPattern": Layers,
  "sheet.rules": SlidersHorizontal,
  "weld.profiles": Layers,
  "frame.cutList": Layers,
};

function humanizeId(id: string): string {
  const leaf = id.replace(/^(feature\.|panel:|sheet\.|weld\.|frame\.|analysis\.|measure\.)/, "");
  return leaf
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export interface ResolveRibbonContext {
  cmds: CommandIndex;
  local: boolean;
  dock?: DockStore | null;
  appCmds?: readonly Command[];
  hintTool?: string | null;
}

/** Resolves a declarative RibbonToolSpec against live Part Studio commands, dock panels, and app commands. */
export function resolveRibbonTool(spec: RibbonToolSpec, ctx: ResolveRibbonContext): ResolvedRibbonTool {
  const { cmds, local, dock, appCmds = [], hintTool } = ctx;

  if (spec.commandId) {
    const id = spec.commandId;
    if (id.startsWith("panel:")) {
      const panelId = id.slice(6);
      const altId = PANEL_ALIASES[panelId];
      const panels = dock?.list() ?? [];
      const panel = panels.find((p) => p.id === panelId || (altId != null && p.id === altId));
      if (panel) {
        const label = spec.alias ?? panel.label;
        return {
          id,
          label,
          commandLabel: panel.label,
          icon: panel.icon ?? FALLBACK_ICONS[id] ?? SlidersHorizontal,
          description: spec.description,
          disabled: false,
          className: "fc fc-reference",
          emphasis: spec.emphasis ?? "default",
          isNext: false,
          onRun: () => dock?.open(panel.id),
        };
      }
      // Fallback for `panel:fea` -> `analysis.fea` app/studio command when FEA is registered as a command.
      if (panelId === "fea") {
        const feaCmd = cmds.get("analysis.fea") ?? appCmds.find((c) => c.id === "analysis.fea");
        if (feaCmd) {
          const reason = feaCmd.enabled?.() === false ? (feaCmd.disabledReason?.() ?? phrase("Not available right now.")) : null;
          return {
            id,
            label: spec.alias ?? feaCmd.label,
            commandLabel: feaCmd.label,
            icon: feaCmd.icon ?? Gauge,
            shortcut: effectiveShortcut(feaCmd.id, feaCmd.shortcut),
            description: spec.description,
            disabled: !!reason,
            disabledReason: reason ?? undefined,
            className: "fc fc-reference",
            emphasis: spec.emphasis ?? "default",
            isNext: false,
            onRun: () => {
              if (!reason) void feaCmd.run();
            },
          };
        }
      }
      const fallbackLabel = spec.alias ?? humanizeId(panelId);
      return {
        id,
        label: fallbackLabel,
        commandLabel: fallbackLabel,
        icon: FALLBACK_ICONS[id] ?? SlidersHorizontal,
        description: spec.description,
        disabled: !dock,
        disabledReason: !dock ? phrase("Panel not available in this view.") : undefined,
        className: "fc fc-reference",
        emphasis: spec.emphasis ?? "default",
        isNext: false,
        onRun: () => dock?.open(panelId === "mass" ? "mass-properties" : panelId),
      };
    }

    const studioCmd = cmds.get(id);
    if (studioCmd) {
      const reason = commandReason(studioCmd);
      return {
        id,
        label: spec.alias ?? studioCmd.label,
        commandLabel: studioCmd.label,
        icon: studioCmd.icon ?? FALLBACK_ICONS[id] ?? Wrench,
        shortcut: effectiveShortcut(studioCmd.id, studioCmd.shortcut),
        description: spec.description ?? studioCmd.description,
        disabled: !!reason,
        disabledReason: reason ?? undefined,
        className: "fc fc-reference",
        emphasis: spec.emphasis ?? "default",
        isNext: false,
        onRun: () => {
          if (!reason) studioCmd.run();
        },
      };
    }

    const appCmd = appCmds.find((c) => c.id === id);
    if (appCmd) {
      const reason = appCmd.enabled?.() === false ? (appCmd.disabledReason?.() ?? phrase("Not available right now.")) : null;
      const cleanLabel = appCmd.label.replace(/…$/, "");
      return {
        id,
        label: spec.alias ?? cleanLabel,
        commandLabel: cleanLabel,
        icon: appCmd.icon ?? FALLBACK_ICONS[id] ?? Wrench,
        shortcut: effectiveShortcut(appCmd.id, appCmd.shortcut),
        description: spec.description,
        disabled: !!reason,
        disabledReason: reason ?? undefined,
        className: "fc fc-reference",
        emphasis: spec.emphasis ?? "default",
        isNext: false,
        onRun: () => {
          if (!reason) void runCommand(appCmd.id);
        },
      };
    }

    const fallbackLabel = spec.alias ?? humanizeId(id);
    return {
      id,
      label: fallbackLabel,
      commandLabel: fallbackLabel,
      icon: FALLBACK_ICONS[id] ?? Wrench,
      description: spec.description,
      disabled: true,
      disabledReason: phrase("Not available in this mode."),
      className: "fc fc-reference",
      emphasis: spec.emphasis ?? "default",
      isNext: false,
      onRun: () => {},
    };
  }

  // Feature kind tool (`feature.<kind>`)
  const kind = spec.kind ?? "script";
  const c = cmds.get(`feature.${kind}`);
  const server = local && needsKernel(kind);
  const fc = featureClassName(featureClass(kind));
  const reason = c ? commandReason(c) : null;
  const fallbackLabel = humanizeId(kind);
  const commandLabel = c?.label ?? fallbackLabel;
  const label = spec.alias ?? commandLabel;
  return {
    id: `feature.${kind}`,
    label,
    commandLabel,
    icon: c?.icon ?? featureKindIcon(kind),
    shortcut: c ? effectiveShortcut(c.id, c.shortcut) : undefined,
    description: server ? serverHint() : (spec.description ?? c?.description),
    disabled: !!reason || !c,
    disabledReason: reason ?? (!c ? phrase("Not available in this session.") : undefined),
    className: [server ? "ps-tool-server" : "", fc].filter(Boolean).join(" "),
    emphasis: spec.emphasis ?? "default",
    isNext: hintTool === kind,
    onRun: () => {
      if (c && !reason) c.run();
    },
  };
}

/** Resolves every group in a ribbon section for rendering or unit testing. */
export function resolveRibbonSection(section: RibbonSectionSpec, ctx: ResolveRibbonContext): ResolvedRibbonGroup[] {
  return section.groups.map((g: RibbonGroupSpec) => ({
    id: g.id,
    label: g.label,
    tools: g.tools.map((tool) => resolveRibbonTool(tool, ctx)),
  }));
}

export function StudioRibbon({
  cmds,
  local,
  readOnly,
  inspect,
  hint,
  customTools,
  onOpenCustomTools,
  onOpenLayoutPreferences,
  trailing,
  preset: presetProp,
  activeSection: activeSectionProp,
  labelStyle: labelStyleProp,
  visibleSections: visibleSectionsProp,
  onSectionChange,
}: StudioRibbonProps) {
  const layout = useScreenLayout();
  useKeymap();
  const dock = useDockStore();
  useDock();
  const cmdVersion = useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);
  const appCmds = useMemo(
    () =>
      registry.list(
        (c) =>
          c.id === "analysis.fea" ||
          c.id.startsWith("sheet.") ||
          c.id.startsWith("frame.") ||
          c.id.startsWith("weld.") ||
          c.id.startsWith("prefs."),
      ),
    [cmdVersion],
  );

  const preset = presetProp ?? layout.ribbonPreset;
  const visibleSections = visibleSectionsProp ?? layout.visibleSections;
  const sections = useMemo(() => getRibbonSections(preset, visibleSections), [preset, visibleSections]);
  const requestedSection = activeSectionProp ?? layout.activeSection;
  const activeSpec = useMemo(() => {
    const match = sections.find((s) => s.id === requestedSection);
    return match ?? getRibbonSection(preset, sections[0]?.id ?? "model");
  }, [preset, sections, requestedSection]);

  const effectiveLabelStyle: LabelStyle = labelStyleProp ?? (layout.iconsOnly ? "none" : layout.labelStyle);
  const selectSection = onSectionChange ?? changeActiveSection;
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const panelId = `${baseId}-panel-${activeSpec.id}`;

  const resolvedGroups = useMemo(
    () =>
      resolveRibbonSection(activeSpec, {
        cmds,
        local,
        dock,
        appCmds,
        hintTool: hint?.tool ?? null,
      }),
    [activeSpec, cmds, local, dock, appCmds, hint?.tool],
  );

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!sections.length) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (index + 1) % sections.length;
    else if (e.key === "ArrowLeft") nextIdx = (index - 1 + sections.length) % sections.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = sections.length - 1;
    if (nextIdx != null) {
      e.preventDefault();
      selectSection(sections[nextIdx].id);
    }
  };

  const openPrefs = () => {
    if (onOpenLayoutPreferences) {
      onOpenLayoutPreferences();
      return;
    }
    const prefsCmd = appCmds.find((c) => c.id === "prefs.layout" || c.id === "prefs.open");
    if (prefsCmd) void runCommand(prefsCmd.id);
  };

  const pinnedCount = customTools?.length ?? 0;
  const iconSize = effectiveLabelStyle === "under" ? 20 : 18;
  const showCustomGroup = activeSpec.id === "custom" && (pinnedCount > 0 || !!onOpenCustomTools);

  return (
    <div className="sr-ribbon" data-preset={preset} data-label-style={effectiveLabelStyle} data-section={activeSpec.id}>
      <div className="sr-tabs-row">
        <div className="sr-tablist" role="tablist" aria-label={phrase("Workspace sections")}>
          {sections.map((sec, idx) => {
            const active = sec.id === activeSpec.id;
            return (
              <button
                key={sec.id}
                type="button"
                id={`${baseId}-tab-${sec.id}`}
                role="tab"
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                className="sr-tab"
                data-section={sec.id}
                title={phrase(sec.description)}
                onClick={() => selectSection(sec.id)}
                onKeyDown={(e) => onTabKeyDown(e, idx)}
              >
                <span>{phrase(sec.label)}</span>
                {sec.id === "custom" && pinnedCount > 0 && (
                  <span className="sr-tab-count" aria-label={`${pinnedCount} pinned`}>
                    {pinnedCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="sr-tabs-trailing">
          {readOnly && (
            <Tooltip content={phrase("View only")} description={phrase("You can look, measure and comment. Editing needs editor access.")}>
              <span className="ps-chip" tabIndex={0}>
                <Badge tone="neutral">{phrase("View only")}</Badge>
              </span>
            </Tooltip>
          )}
          {local && !readOnly && (
            <Tooltip content={phrase("Sketches only")} description={phrase(OFFLINE_MESSAGE)}>
              <span className="ps-chip" tabIndex={0}>
                <Badge tone="warning">{phrase("Sketches only")}</Badge>
              </span>
            </Tooltip>
          )}
          {pinnedCount > 0 && activeSpec.id !== "custom" && (
            <button
              type="button"
              className="sr-custom-chip"
              onClick={() => selectSection("custom")}
              title={phrase("Open pinned Custom Tools")}
            >
              <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{phrase("Custom")} ({pinnedCount})</span>
            </button>
          )}
          {inspect?.map((i) => (
            <span key={i.id} className="ps-inspect">
              {i.render ? i.render(true) : null}
            </span>
          ))}
          {trailing}
          <Tooltip content={phrase("Switch to compact Intent Bar")} description={phrase("Return to the single-row toolbar")}>
            <button
              type="button"
              className="sr-mode-btn"
              aria-label={phrase("Switch to compact Intent Bar")}
              onClick={() => changeToolbarStyle("bar")}
            >
              <PanelTop size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </Tooltip>
          {(onOpenLayoutPreferences || appCmds.some((c) => c.id === "prefs.layout" || c.id === "prefs.open")) && (
            <Tooltip content={phrase("Layout preferences")} description={phrase("Change workspace template, label placement, or visible sections")}>
              <button
                type="button"
                className="sr-mode-btn"
                aria-label={phrase("Layout preferences")}
                onClick={openPrefs}
              >
                <SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <div
        id={panelId}
        role="toolbar"
        aria-label={phrase(`${activeSpec.label} tools`)}
        aria-labelledby={`${baseId}-tab-${activeSpec.id}`}
        className="sr-strip"
        data-label-style={effectiveLabelStyle}
        data-preset={preset}
        data-section={activeSpec.id}
      >
        {resolvedGroups.map((group, gIdx) => (
          <div key={group.id} className="sr-group-wrap" style={{ display: "contents" }}>
            {gIdx > 0 && <span className="sr-divider" role="separator" aria-orientation="vertical" />}
            <div className="sr-group" role="group" aria-label={phrase(group.label)} data-group={group.id}>
              <div className="sr-group-tools">
                {group.tools.map((tool) => {
                  const Icon = tool.icon;
                  const tipTitle =
                    tool.label !== tool.commandLabel
                      ? `${phrase(tool.label)} (${phrase(tool.commandLabel)})`
                      : phrase(tool.label);
                  const tipDesc = tool.disabledReason ?? tool.description;
                  return (
                    <Tooltip
                      key={tool.id}
                      content={tipTitle}
                      shortcut={tool.shortcut}
                      description={tipDesc}
                      side="bottom"
                    >
                      <button
                        type="button"
                        className={[
                          "sr-tool",
                          tool.className,
                          tool.emphasis === "primary" ? "is-primary-tool" : "",
                          tool.isNext ? "is-next" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        data-tool={tool.id}
                        aria-label={effectiveLabelStyle === "none" ? phrase(tool.label) : undefined}
                        aria-disabled={tool.disabled ? true : undefined}
                        onClick={() => {
                          if (!tool.disabled) tool.onRun();
                        }}
                      >
                        <span className="sr-tool-icon fc-glyph" aria-hidden="true">
                          <Icon size={iconSize} strokeWidth={1.65} />
                        </span>
                        {effectiveLabelStyle !== "none" && <span className="sr-tool-label">{phrase(tool.label)}</span>}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
              <span className="sr-group-label" aria-hidden="true">
                {phrase(group.label)}
              </span>
            </div>
          </div>
        ))}

        {showCustomGroup && (
          <div className="sr-group-wrap" style={{ display: "contents" }}>
            {resolvedGroups.length > 0 && <span className="sr-divider" role="separator" aria-orientation="vertical" />}
            <div className="sr-group" role="group" aria-label={phrase("Pinned Custom Tools")} data-group="custom-pinned">
              <div className="sr-group-tools">
                {(customTools ?? []).map((ct) => {
                  const IconComp = typeof ct.icon === "function" ? ct.icon : null;
                  const glyphStr = typeof ct.icon === "string" && ct.icon.trim() ? ct.icon.trim() : null;
                  return (
                    <Tooltip key={ct.id} content={ct.name} description={ct.description ?? phrase("Run custom tool")} side="bottom">
                      <button
                        type="button"
                        className="sr-tool fc fc-add"
                        data-custom-tool={ct.id}
                        aria-label={effectiveLabelStyle === "none" ? ct.name : undefined}
                        onClick={ct.onRun}
                      >
                        <span className="sr-tool-icon fc-glyph" aria-hidden="true">
                          {IconComp ? (
                            <IconComp size={iconSize} strokeWidth={1.65} />
                          ) : glyphStr ? (
                            <span className="sr-tool-glyph-text">{glyphStr}</span>
                          ) : (
                            <Sparkles size={iconSize} strokeWidth={1.65} />
                          )}
                        </span>
                        {effectiveLabelStyle !== "none" && <span className="sr-tool-label">{ct.name}</span>}
                      </button>
                    </Tooltip>
                  );
                })}
                {onOpenCustomTools && (
                  <Tooltip content={phrase("Custom Tools")} description={phrase("Create, import, or pin custom CAD tools")} side="bottom">
                    <button
                      type="button"
                      className="sr-tool fc fc-reference"
                      data-custom-tool="manage"
                      aria-label={effectiveLabelStyle === "none" ? phrase("Manage Custom Tools") : undefined}
                      onClick={onOpenCustomTools}
                    >
                      <span className="sr-tool-icon fc-glyph" aria-hidden="true">
                        <Plus size={iconSize} strokeWidth={1.75} />
                      </span>
                      {effectiveLabelStyle !== "none" && <span className="sr-tool-label">{phrase("Custom Tools")}</span>}
                    </button>
                  </Tooltip>
                )}
              </div>
              <span className="sr-group-label" aria-hidden="true">
                {phrase("My Custom Tools")}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
