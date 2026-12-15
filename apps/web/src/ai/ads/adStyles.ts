/**
 * The four product pictures made of a part (Generate image), a picture the
 * user describes in words, and the prompt for each.
 * Every prompt starts from the same rule: the attached render is the real
 * product, so its geometry must come out exactly as modelled; marketplaces
 * reject pictures that do not show the product as it is.
 */

export interface ProductInfo {
  /** The part's name; a default "Part 3" is not worth telling the model. */
  name?: string;
  material?: string;
  /** Bounding box, mm. */
  size?: readonly [number, number, number];
}

export interface AdStyle {
  id: "main" | "lifestyle" | "detail" | "scale" | "custom";
  label: string;
  brief: string;
}

/** A picture as the user described it: their words lead, the product stays as modelled. */
export function customStyle(prompt: string): AdStyle {
  const words = prompt.trim().replace(/\s+/g, " ").slice(0, 600);
  return {
    id: "custom",
    label: "Your picture",
    brief: `The picture the user asked for: “${words}”. Follow it for the scene, setting, lighting, camera angle, style and anything else it asks; where it changes the product's colour or finish, do that too, but never its shape.`,
  };
}

export const AD_STYLES: readonly AdStyle[] = [
  {
    id: "main",
    label: "Main listing",
    brief: "Main listing image: the product alone on a pure white background (RGB 255, 255, 255), soft even studio lighting with a faint natural shadow beneath it, centred and filling about 85% of the square frame, seen from the same angle as the render.",
  },
  {
    id: "lifestyle",
    label: "Lifestyle",
    brief: "Lifestyle image: the product in a realistic place where it would be used; choose a fitting scene. Natural light and a shallow depth of field, with the product as the clear subject, in sharp focus.",
  },
  {
    id: "detail",
    label: "Close-up",
    brief: "Close-up image: a macro shot of the product’s most distinctive feature and its surface finish, on a clean neutral background with crisp studio lighting.",
  },
  {
    id: "scale",
    label: "Size and scale",
    brief: "Size image: the product held in a hand or set beside a common everyday object, so its real size is obvious at a glance, on a clean, bright, neutral background.",
  },
];

const isDefaultName = (n?: string) => !n?.trim() || /^part\s*\d*$/i.test(n.trim());

const mm = (n: number) => (n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10));

export function adPrompt(style: AdStyle, p: ProductInfo): string {
  return [
    style.id === "custom" ? "Create a photorealistic picture of the product in the attached image." : "Create a professional e-commerce product photograph of the product in the attached image.",
    "The attached image is a 3D CAD render of the real product. Keep its shape, proportions, holes, edges and every detail exactly as shown: do not add, remove or change any feature, and do not add other parts.",
    isDefaultName(p.name) ? "" : `The product is called “${p.name!.trim()}”.`,
    p.material ? `It is made of ${p.material}; show a realistic ${p.material} surface finish${p.material === "PLA" ? " (a 3D-printed plastic part, with faint layer lines)" : ""}.` : "Keep the colour and finish shown in the render.",
    // check-ui-allow glyph-icon: the multiplication sign of a size, in text sent to the image model
    p.size ? `Its real size is about ${p.size.map(mm).join(" × ")} mm.` : "",
    style.brief,
    "Photorealistic, sharp, accurate colours. No text, labels, logos, watermarks or borders anywhere in the image.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** A part's size from its mesh: the bounding box, mm. */
export function sizeOf(positions: ArrayLike<number>): [number, number, number] | undefined {
  if (positions.length < 3) return undefined;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}
