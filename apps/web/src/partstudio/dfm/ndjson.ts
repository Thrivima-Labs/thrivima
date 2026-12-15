/** R7-I: newline-delimited JSON, as the `/dfm` endpoint streams its rows. Tiny and pure: the regen provider uses it. */

/** Whole events in `buffer`, and the unfinished tail to keep for the next chunk. */
export function ndjsonLines(buffer: string): { events: Record<string, unknown>[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  const events: Record<string, unknown>[] = [];
  for (const line of parts) {
    const t = line.trim();
    if (!t) continue;
    try {
      events.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      // A broken line is skipped: the final report carries everything again.
    }
  }
  return { events, rest };
}

/** Calls `onEvent` for each line of the response body as it arrives. */
export async function readNdjson(body: ReadableStream<Uint8Array>, onEvent: (e: Record<string, unknown>) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? dec.decode() : dec.decode(value, { stream: true });
    const { events, rest } = ndjsonLines(done ? `${buf}\n` : buf);
    buf = rest;
    for (const e of events) onEvent(e);
    if (done) return;
  }
}
