/**
 * R7-G: what the Component imports eagerly for reference images: which
 * features to draw, and a slot that loads the layer (MediaLayer.tsx) only
 * when a canvas or decal exists.
 */
import { lazy, Suspense, useMemo, type ComponentProps } from "react";
import type { Feature } from "../doc/types";
import type { FeatureStatus } from "../partstudio/regen";
import type { MediaItem } from "./MediaLayer";

const MediaLayer = lazy(() => import("./MediaLayer"));

export const MEDIA_KIND_SET: ReadonlySet<string> = new Set(["canvas", "decal"]);

/** The canvases and decals to draw: the open dialog's draft in place of (or beside) its feature. */
export function mediaItemsOf(features: readonly Feature[], draftIn: Pick<Feature, "id" | "kind" | "name" | "order" | "params"> | null | undefined, statuses: Record<string, FeatureStatus> | undefined, shown: (f: Feature) => boolean): MediaItem[] {
  const draft: Feature | null = draftIn ? { id: draftIn.id, kind: draftIn.kind, name: draftIn.name, order: draftIn.order, params: draftIn.params, suppressed: false } : null;
  const list = features.filter((f) => MEDIA_KIND_SET.has(f.kind) && shown(f)).map((f) => (draft && draft.id === f.id ? draft : f));
  if (draft && MEDIA_KIND_SET.has(draft.kind) && !list.some((f) => f.id === draft.id)) list.push(draft);
  return list.map((feature) => {
    const data = statuses?.[feature.id]?.data as { frame?: MediaItem["frame"]; faces?: string[] } | undefined;
    return { feature, frame: data?.frame ?? null, faces: data?.faces ?? (feature.params.faces?.t === "refs" ? feature.params.faces.v : []) };
  });
}

export function MediaLayerSlot(p: ComponentProps<typeof MediaLayer>) {
  // Items are rebuilt every render; the layer only needs new ones when they change.
  const key = JSON.stringify(p.items.map((i) => [i.feature.params, i.frame, i.faces]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo(() => p.items, [key]);
  if (!items.length) return null;
  return (
    <Suspense fallback={null}>
      <MediaLayer {...p} items={items} />
    </Suspense>
  );
}
