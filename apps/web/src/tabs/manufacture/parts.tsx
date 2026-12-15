/** Small pieces the manufacturing sections share. */
export function Notes({ warnings, skipped }: { warnings: readonly string[]; skipped?: readonly { studio: string; name: string; reason: string }[] }) {
  const w = [...new Set(warnings)];
  return (
    <>
      {w.length > 0 && (
        <ul className="mfg-notes" data-testid="mfg-warnings">
          {w.map((x) => <li key={x}>{x}</li>)}
        </ul>
      )}
      {!!skipped?.length && (
        <details className="mfg-skipped">
          <summary>{skipped.length} part{skipped.length === 1 ? "" : "s"} left out</summary>
          <ul>{skipped.map((s) => <li key={`${s.studio}/${s.name}`}><strong>{s.name}</strong> ({s.studio}): {s.reason}</li>)}</ul>
        </details>
      )}
    </>
  );
}

/** "250 × 210 × 220": sizes written the way drawings write them. */
export const dims = (v: readonly number[]) => v.map(String).reduce((a, b) => `${a} × ${b}`);
