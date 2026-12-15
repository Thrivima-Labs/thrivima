import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientTiming, RegenerateTimings } from "./regen";
import { describeBreakdown, formatMs, rebuildBreakdown, slowFeatureTime } from "./regenTiming";
import { RebuildBreakdownTable } from "./StudioStatus";

const client: ClientTiming = { start: 1000, fetchMs: 150, decodeMs: 8.24, decodedIn: "worker", mergeMs: 0.31, end: 1160, bytes: 52_000 };
const full: RegenerateTimings = { total_ms: 120, regen_ms: 90, output_ms: 25, features_rebuilt: 2, features_reused: 12, bodies_sent: 1, bodies_unchanged: 5, cache: "partial" };

describe("rebuildBreakdown", () => {
  it("runs from the request to the frame that drew it", () => {
    const b = rebuildBreakdown(full, client, 1184)!;
    expect(b.wallMs).toBe(184);
    expect(b.drawn).toBe(true);
    expect(b.transferMs).toBe(30);
    expect(b.drawMs).toBe(24);
    expect(b.features).toEqual({ reused: 12, total: 14 });
    expect(b.parts).toEqual({ sent: 1, total: 6 });
  });

  it("ends at the merge until the draw is known, and ignores a draw from before it", () => {
    expect(rebuildBreakdown(full, client)).toMatchObject({ wallMs: 160, drawn: false });
    expect(rebuildBreakdown(full, client, 900)).toMatchObject({ wallMs: 160, drawn: false });
  });

  it("works with an old server's total_ms alone", () => {
    const b = rebuildBreakdown({ total_ms: 120 }, client, 1184)!;
    expect(b.features).toBeUndefined();
    expect(b.parts).toBeUndefined();
    expect(b.regenMs).toBeUndefined();
    expect(describeBreakdown(b).notes).toEqual([]);
  });

  it("is null without client times, so the status bar falls back to total_ms", () => {
    expect(rebuildBreakdown(full, undefined)).toBeNull();
  });
});

describe("describeBreakdown", () => {
  it("formats the status bar text, tooltip, rows and notes", () => {
    expect(describeBreakdown(rebuildBreakdown(full, client, 1184)!)).toMatchInlineSnapshot(`
      {
        "label": "184 ms",
        "notes": [
          "Reused 12 of 14 features",
          "Sent 1 of 6 parts",
        ],
        "rows": [
          {
            "label": "Server",
            "value": "120 ms",
          },
          {
            "label": "Rebuild features",
            "sub": true,
            "value": "90 ms",
          },
          {
            "label": "Meshes and output",
            "sub": true,
            "value": "25 ms",
          },
          {
            "label": "Transfer",
            "value": "30 ms",
          },
          {
            "label": "Decode (in the background)",
            "value": "8.2 ms",
          },
          {
            "label": "Match unchanged parts",
            "value": "0.3 ms",
          },
          {
            "label": "Draw",
            "value": "24 ms",
          },
        ],
        "tooltip": "From request to drawn: server 120 ms, transfer 30 ms, decode 8.2 ms, draw 24 ms · reused 12 of 14 features · sent 1 of 6 parts",
        "totalLabel": "From request to drawn",
      }
    `);
  });

  it("explains a slow open: the wait for a worker, in the order the time was spent", () => {
    // The report that started this: 82 s of server time around a 0.7 ms cache hit.
    const t: RegenerateTimings = {
      total_ms: 82_127, load_ms: 3.2, sources_ms: 41.5, blobs_ms: 0, queued_ms: 82_079.4, regen_ms: 0.7, output_ms: 2.1,
      features_rebuilt: 0, features_reused: 105, bodies_sent: 1, bodies_unchanged: 0, cache: "hit",
    };
    const c: ClientTiming = { ...client, start: 0, fetchMs: 83_044, end: 83_100 };
    const b = rebuildBreakdown(t, c, 83_398)!;
    const v = describeBreakdown(b);
    expect(v.rows.map((r) => [r.label, r.value, !!r.sub])).toEqual([
      ["Server", "82,127 ms", false],
      // 3.2 ms of loading is under 2 % of the server's time: left out.
      ["Load linked documents", "42 ms", true],
      ["Wait for a worker", "82,079 ms", true],
      ["Rebuild features", "0.7 ms", true],
      ["Meshes and output", "2.1 ms", true],
      ["Transfer", "917 ms", false],
      ["Decode (in the background)", "8.2 ms", false],
      ["Match unchanged parts", "0.3 ms", false],
      ["Draw", "298 ms", false],
    ]);
    // The phases account for the server's whole time.
    const phases = (b.loadMs ?? 0) + (b.sourcesMs ?? 0) + (b.blobsMs ?? 0) + (b.queuedMs ?? 0) + (b.regenMs ?? 0) + (b.outputMs ?? 0) + (b.otherMs ?? 0);
    expect(phases).toBeCloseTo(82_127, 6);
    expect(v.tooltip).toContain("server 82,127 ms (82,079 ms waiting for a worker)");
  });

  it("shows server time no phase accounts for, and says when the request joined another", () => {
    const b = rebuildBreakdown({ total_ms: 200, load_ms: 2, sources_ms: 0, queued_ms: 100, regen_ms: 40, output_ms: 20, joined: true }, client)!;
    expect(b.otherMs).toBe(38);
    const v = describeBreakdown(b);
    expect(v.rows.filter((r) => r.sub).map((r) => r.label)).toEqual(["Wait for the same rebuild", "Rebuild features", "Meshes and output", "Other server work"]);
    expect(v.notes).toContain("Answered from the same rebuild another request had started");
  });

  it("adds no wait row for a server that does not report one", () => {
    const v = describeBreakdown(rebuildBreakdown(full, client, 1184)!);
    expect(v.rows.some((r) => r.label.startsWith("Wait"))).toBe(false);
    expect(v.rows.some((r) => r.label === "Other server work")).toBe(false);
  });

  it("says when a part had to be fetched again", () => {
    const b = rebuildBreakdown({ total_ms: 10 }, { ...client, refetched: true, decodedIn: "main" })!;
    const v = describeBreakdown(b);
    expect(v.notes).toEqual(["Fetched again in full: a part the server skipped was not held here"]);
    expect(v.rows.find((r) => r.label.startsWith("Decode"))?.label).toBe("Decode");
    expect(v.totalLabel).toBe("From request to received");
  });

  it("renders the popover's table", () => {
    const html = renderToStaticMarkup(createElement(RebuildBreakdownTable, { timing: describeBreakdown(rebuildBreakdown(full, client, 1184)!) }));
    expect(html.replace(/></g, ">\n<")).toMatchInlineSnapshot(`
      "<div class="ps-timing-body">
      <div class="ui-caption">Last rebuild</div>
      <table class="ps-timing-table">
      <tbody>
      <tr>
      <th scope="row">Server</th>
      <td class="num">120 ms</td>
      </tr>
      <tr class="is-sub">
      <th scope="row">Rebuild features</th>
      <td class="num">90 ms</td>
      </tr>
      <tr class="is-sub">
      <th scope="row">Meshes and output</th>
      <td class="num">25 ms</td>
      </tr>
      <tr>
      <th scope="row">Transfer</th>
      <td class="num">30 ms</td>
      </tr>
      <tr>
      <th scope="row">Decode (in the background)</th>
      <td class="num">8.2 ms</td>
      </tr>
      <tr>
      <th scope="row">Match unchanged parts</th>
      <td class="num">0.3 ms</td>
      </tr>
      <tr>
      <th scope="row">Draw</th>
      <td class="num">24 ms</td>
      </tr>
      <tr class="is-total">
      <th scope="row">From request to drawn</th>
      <td class="num">184 ms</td>
      </tr>
      </tbody>
      </table>
      <ul class="ps-timing-notes">
      <li>Reused 12 of 14 features</li>
      <li>Sent 1 of 6 parts</li>
      </ul>
      </div>"
    `);
  });
});

describe("formatMs and slowFeatureTime", () => {
  it("keeps a tenth below 10 ms only", () => {
    expect(formatMs(0.04)).toBe("0.0 ms");
    expect(formatMs(8.25)).toBe("8.3 ms");
    expect(formatMs(12.6)).toBe("13 ms");
    expect(formatMs(1234)).toBe("1,234 ms");
  });

  it("shows a feature's time from 50 ms", () => {
    expect(slowFeatureTime(undefined)).toBeNull();
    expect(slowFeatureTime(49.9)).toBeNull();
    expect(slowFeatureTime(50)).toBe("50 ms");
    expect(slowFeatureTime(640.4)).toBe("640 ms");
    expect(slowFeatureTime(2380)).toBe("2.4 s");
  });
});
