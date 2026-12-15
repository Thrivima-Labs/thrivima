/**
 * Which highlight style each ref shows. Selection, hover and the consumer's
 * `highlights` all end up as one style per ref; the renderer only paints.
 */
import type { Highlight, HighlightStyle, Ref } from "./types";

/**
 * Selection beats hover, which beats `highlights` (later entries win among
 * those): what the user just did must stay visible over background context
 * such as a dialog's chosen references.
 */
export function resolveHighlights(
  selected: ReadonlySet<Ref>,
  hover: Ref | null | undefined,
  highlights: readonly Highlight[] | undefined,
): Map<Ref, HighlightStyle> {
  const out = new Map<Ref, HighlightStyle>();
  for (const h of highlights ?? []) for (const r of h.refs) out.set(r, h.style);
  if (hover) out.set(hover, "preselect");
  for (const r of selected) out.set(r, "select");
  return out;
}

/** A body is addressed as "body:<id>" (C1) or, until integration week, by its bare id (fixes PS-19). */
export const bodyStyle = (styles: ReadonlyMap<Ref, HighlightStyle>, bodyId: string): HighlightStyle | undefined =>
  styles.get(`body:${bodyId}`) ?? styles.get(bodyId);

export const hasBodyRef = (refs: ReadonlySet<string>, bodyId: string) => refs.has(bodyId) || refs.has(`body:${bodyId}`);

/**
 * The id a drawn body answers to: its owner's for a part drawn on behalf of
 * another body (a part inside a sub-assembly, drawn on its own so it keeps its
 * material), else its own. Picks, selection, hiding and sections use it.
 */
export const bodyKey = (b: { id: string; owner?: string }) => b.owner ?? b.id;

/**
 * The token each style draws in (plan §3.6; D-5: selection is amber). The
 * lit overlays, boundaries and halos of §3.6 come with S1 M2.
 */
export const HIGHLIGHT_TOKENS: Readonly<Record<HighlightStyle, string>> = {
  select: "--select",
  preselect: "--preselect",
  "select-2": "--select-2",
  reference: "--sk-reference",
  "preview-add": "--preview-add",
  "preview-remove": "--preview-remove",
  error: "--danger",
};

/** Emissive strength of a whole-body highlight (plan §3.6: selected .25, hovered .12). */
export const BODY_EMISSIVE: Readonly<Record<HighlightStyle, number>> = {
  select: 0.25,
  preselect: 0.12,
  "select-2": 0.25,
  reference: 0.2,
  "preview-add": 0.2,
  "preview-remove": 0.2,
  error: 0.25,
};

/**
 * How far a highlighted body's own colour moves toward the style's token
 * (mixed in sRGB) before it is lit. The emissive alone only adds a little
 * red to a blue or grey part, which tone mapping turns lavender or pink;
 * the tint makes the lit surface itself read amber, on Paper as on
 * Graphite. An addition to plan §3.6, for the designer to confirm or
 * retune once M2's halos and face overlays are in.
 */
export const BODY_TINT: Readonly<Record<HighlightStyle, number>> = {
  select: 0.55,
  preselect: 0.25,
  "select-2": 0.55,
  reference: 0.4,
  "preview-add": 0.45,
  "preview-remove": 0.45,
  error: 0.55,
};

/** A highlighted body's own edges, CSS px (plan §3.6: selected 2.5, hovered 2). */
export const BODY_EDGE_WIDTH_PX: Readonly<Record<HighlightStyle, number>> = {
  select: 2.5,
  preselect: 2,
  "select-2": 2.5,
  reference: 2,
  "preview-add": 2,
  "preview-remove": 2,
  error: 2.5,
};

/**
 * How each style draws a face or an edge (plan §3.6, UX-F). A highlighted
 * face gets a lit overlay in the style's colour, so it keeps the part's
 * shading, outlined over a halo; a highlighted edge is drawn wider over a
 * halo, and selected-like styles also draw the part of the edge that faces
 * hide, dashed and faint, so it stays findable behind the part.
 *
 * The styles must read apart from each other and from the bare part in both
 * themes: hover (preselect) is lighter and thinner than selection, the
 * second reference set (select-2, e.g. a mate's second pick) is magenta,
 * errors are red, previews green (add) or red (remove) over the part's own shading.
 */
export interface HighlightLook {
  /** Colour token. */
  token: string;
  /** Opacity of the lit face overlay. */
  face: number;
  /** Emissive strength of the face overlay, in its own colour. */
  emissive: number;
  /** Face outline width, CSS px. */
  outline: number;
  /** Outline the faces with dashes and no halo (no style does since previews became solid). */
  outlineDashed: boolean;
  /** Highlighted edge width, CSS px. */
  edge: number;
  /** Also draw the hidden part of a highlighted edge (dashed, faint). */
  hiddenPass: boolean;
}

// Face opacities were set by measuring the Iso plate in both themes (see
// e2e/viewport.mjs "highlight styles"): selection reads amber at hue 29-32°
// and about ΔE 65 from the bare part, hover about ΔE 30-40 from both.
const selectLike = (token: string): HighlightLook => ({ token, face: 0.8, emissive: 0.12, outline: 2.5, outlineDashed: false, edge: 3, hiddenPass: true });

export const HIGHLIGHT_LOOKS: Readonly<Record<HighlightStyle, Readonly<HighlightLook>>> = {
  select: selectLike("--select"),
  "select-2": selectLike("--select-2"),
  error: selectLike("--danger"),
  preselect: { token: "--preselect", face: 0.55, emissive: 0.08, outline: 2.5, outlineDashed: false, edge: 2.5, hiddenPass: false },
  reference: { token: "--sk-reference", face: 0.4, emissive: 0.05, outline: 2, outlineDashed: false, edge: 2, hiddenPass: false },
  // Light enough that the new faces keep the part's own shading, so a preview looks like the part it will be.
  "preview-add": { token: "--preview-add", face: 0.4, emissive: 0.05, outline: 2, outlineDashed: false, edge: 2.5, hiddenPass: false },
  "preview-remove": { token: "--preview-remove", face: 0.4, emissive: 0.05, outline: 2, outlineDashed: false, edge: 2.5, hiddenPass: false },
};

/**
 * The face overlay's albedo is the token at this fraction (linear): a face
 * turned to the light then shows about the token's own colour, and faces
 * turned away darken from it, as the part's own faces do. At full albedo
 * the lit top face washed out to salmon (hue 22°) through the tone mapper.
 */
export const OVERLAY_ALBEDO = 0.5;

/** Every highlight line is drawn over a line this much wider in --select-halo, CSS px (plan §3.6). */
export const HALO_EXTRA_PX = 2;
/** Opacity of the hidden pass of a highlighted edge (plan §3.6). */
export const HIDDEN_HIGHLIGHT_OPACITY = 0.35;
/** Dash and gap of dashed highlight lines, CSS px. */
export const DASH_PX = 6;
export const GAP_PX = 4;
