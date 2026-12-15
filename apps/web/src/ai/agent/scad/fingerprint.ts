/** What an OpenSCAD tab holds that a change can touch: Undo from the change card is safe while this still matches. */
export const scadFingerprint = (source: string) => `scad:${source.length}:${hash(source)}`;

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
