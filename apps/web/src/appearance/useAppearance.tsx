/**
 * Transparency from the right-click menu, in a Component (parts) and an
 * Assembly (instances): the "Appearance" submenu (presets on the right-clicked
 * object, "Opacity and more…" for the rest) and the Appearance dock panel it
 * opens (opacity slider and field, presets, Apply to, Reset). The Component
 * stores the change (opacity.ts: one op, one undo step); while the slider is
 * dragged the view shows `preview` and nothing is saved until it is let go.
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Blend, SlidersHorizontal } from "lucide-react";
import { Spinner, useDock, useDockPanel, type MenuItem } from "../ui";
import { OPACITY_PRESETS, pctLabel, presetOf, targetsOf, type AppearanceItem, type ApplyTo } from "./opacity";

const AppearancePanel = lazy(() => import("./AppearancePanel"));

export interface AppearanceHost {
  /** "instance" in an Assembly, "part" in a Component: the panel's words and its Apply to choices. */
  noun: "instance" | "part";
  items: readonly AppearanceItem[];
  /** The selected items, by id: the panel's target when nothing was right-clicked. */
  selected: readonly string[];
  readOnly: boolean;
  /** Store `opacity` (null: reset) on `ids`, one undo step. */
  commit(ids: string[], opacity: number | null, label: string): void;
}

export interface AppearanceApi {
  host: AppearanceHost;
  target: AppearanceItem | null;
  applyTo: ApplyTo;
  setApplyTo(a: ApplyTo): void;
  /** What Apply to reaches from the target now. */
  targets: string[];
  /** The opacity shown: a drag in progress, else the target's. */
  shown: number;
  set(opacity: number | null, live?: boolean): void;
}

export interface AppearanceController {
  /** The "Appearance" submenu for these ids (the right-clicked object first). */
  menu(ids: readonly string[]): MenuItem | null;
  /** Opacity drawn while the slider is dragged, by id; null otherwise. */
  preview: Readonly<Record<string, number>> | null;
}

export function useAppearance(host: AppearanceHost): AppearanceController {
  const dock = useDock();
  const [targetId, setTargetId] = useState<string | null>(null);
  const [applyTo, setApplyTo] = useState<ApplyTo>("this");
  const [preview, setPreview] = useState<Record<string, number> | null>(null);
  const selectedKey = host.selected.join(",");
  const prevSelected = useRef(selectedKey);
  useEffect(() => {
    if (prevSelected.current !== selectedKey) {
      prevSelected.current = selectedKey;
      setTargetId(null);
    }
  }, [selectedKey]);
  useEffect(() => {
    if (dock.active !== "appearance") setTargetId(null);
  }, [dock.active]);
  const byId = new Map(host.items.map((i) => [i.id, i]));
  const target = (targetId && byId.get(targetId)) || (host.selected.length ? byId.get(host.selected[0]) ?? null : null);
  const targets = target ? targetsOf(host.items, target.id, applyTo) : [];
  const word = (ids: readonly string[], first: string) => (ids.length === 1 ? first : `${ids.length} ${host.noun === "instance" ? "instances" : "parts"}`);

  const api: AppearanceApi = {
    host, target, applyTo, setApplyTo, targets,
    shown: preview && target && preview[target.id] != null ? preview[target.id] : target?.opacity ?? 1,
    set(opacity, live = false) {
      if (!target || host.readOnly) return;
      if (live && opacity != null) {
        setPreview(Object.fromEntries(targets.map((id) => [id, opacity])));
        return;
      }
      setPreview(null);
      host.commit(targets, opacity, `${word(targets, target.name)}: ${opacity == null ? "opacity reset" : `opacity ${pctLabel(opacity)}`}`);
    },
  };

  const itemsKey = host.items.map((i) => `${i.id}:${i.opacity}:${i.visible ? 1 : 0}`).join(",");
  useDockPanel(
    {
      id: "appearance", label: "Appearance", icon: Blend, group: "tab", order: 46,
      description: `How opaque the ${host.noun === "instance" ? "instances" : "parts"} are drawn: a slider, presets, and which others it applies to. Display only; exports are unchanged.`,
      render: () => <Suspense fallback={<Spinner size={12} label="Loading the appearance panel" />}><AppearancePanel api={api} /></Suspense>,
    },
    [itemsKey, target?.id, applyTo, JSON.stringify(preview), host.readOnly, host.selected.join(",")],
  );

  const menu = (ids: readonly string[]): MenuItem | null => {
    const first = ids.length ? byId.get(ids[0]) : undefined;
    if (!first) return null;
    const list = ids.filter((id) => byId.has(id));
    const now = list.every((id) => byId.get(id)!.opacity === first.opacity) ? first.opacity : null;
    const ro = host.readOnly ? { disabled: true as const, disabledReason: "View only: you can't change this document." } : {};
    return {
      kind: "submenu", id: "appearance", label: "Appearance", icon: Blend,
      items: [
        ...OPACITY_PRESETS.map((p): MenuItem => ({
          kind: "radio", group: "opacity", value: String(p.value), label: p.label, checked: now != null && presetOf(now)?.value === p.value,
          onSelect: () => host.commit(list, p.value, `${word(list, first.name)}: ${p.label === "Opaque" ? "opaque" : p.label === "Hidden" ? "hidden" : `opacity ${p.label}`}`),
          ...ro,
        })),
        { kind: "separator" },
        {
          id: "appearance.more", label: "Opacity and more…", icon: SlidersHorizontal,
          onSelect: () => {
            setTargetId(first.id);
            setApplyTo("this");
            dock.open("appearance");
          },
        },
        {
          id: "appearance.reset", label: "Reset", onSelect: () => host.commit(list, null, `${word(list, first.name)}: opacity reset`),
          ...(host.readOnly ? ro : list.every((id) => byId.get(id)!.opacity === 1) ? { disabled: true as const, disabledReason: "Already opaque." } : {}),
        },
      ],
    };
  };

  return { menu, preview };
}
