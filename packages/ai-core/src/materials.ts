/**
 * Standard materials and their densities (g/cm³), the same table the app's
 * Parts list and BOM use (apps/web/src/tabs/bomData.ts `MATERIALS`), so a
 * material an agent sets gives the mass a user would see.
 */
export const MATERIALS: Readonly<Record<string, number>> = {
  "Steel": 7.85, "Stainless steel 304": 8.0, "Aluminium 6061": 2.7, "Brass": 8.5, "Copper": 8.96, "Titanium Ti-6Al-4V": 4.43,
  "ABS": 1.04, "PLA": 1.24, "PETG": 1.27, "Nylon PA12": 1.01, "Polycarbonate": 1.2, "Acetal (POM)": 1.41, "Wood (oak)": 0.75,
  "TPU 95A": 1.21, "Anodised aluminium": 2.7, "FR-4 (PCB)": 1.85, "Carbon fibre": 1.6,
};

/** A material by name, forgiving case, "aluminum" and temper suffixes (e.g. "6061-T6"); null when unknown. */
export function findMaterial(name: string): string | null {
  const k = name.trim().toLowerCase().replace("aluminum", "aluminium").replace("anodized", "anodised").replace("fiber", "fibre");
  return (
    Object.keys(MATERIALS).find((m) => m.toLowerCase() === k)
    ?? Object.keys(MATERIALS).find((m) => m.toLowerCase().startsWith(k))
    ?? Object.keys(MATERIALS).find((m) => k.startsWith(m.toLowerCase()))
    ?? null
  );
}
