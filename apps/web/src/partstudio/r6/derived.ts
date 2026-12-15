/** The Derived feature (R6), the pure part: what the kernel reports and what the dialog says. */

/** `FeatureStatus.data` of a Derived feature (gc-features regen/derived.rs). */
export interface DerivedData {
  source: string;
  parts: { id: string; name: string; kind?: string }[];
  sketches: { id: string; name: string }[];
  configurations?: string[];
}

export interface VersionInfo { id: string; name: string; created_at: number; branch_name?: string }

/** The newest version (by time), or null. */
export function latestVersion(versions: readonly VersionInfo[]): VersionInfo | null {
  return versions.reduce<VersionInfo | null>((a, v) => (!a || v.created_at > a.created_at ? v : a), null);
}

/** "Brings 2 of 3 parts and 1 sketch from Motor (NEMA17-40)." */
export function derivedSummary(d: DerivedData, parts: readonly string[], sketches: readonly string[]): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const brought = parts.length ? `${parts.length} of ${n(d.parts.length, "part", "parts")}` : sketches.length ? "" : n(d.parts.length, "part", "parts");
  const sk = sketches.length ? n(sketches.length, "sketch", "sketches") : "";
  const what = [brought, sk].filter(Boolean).join(" and ") || "nothing";
  return `Brings ${what} from ${d.source}. They follow it: every change there rebuilds them here.`;
}
