/**
 * Gallery: the format and error helpers (contract C8). Every value is computed
 * from a fixed reference time, so screenshots do not change from run to run.
 */
import { ApiError } from "../../../api/http";
import { absoluteTime, formatLength, friendlyError, plural, relativeTime, uiLocale } from "../../format";
import "./format.css";

export const title = "Format helpers";
export const order = 90;

const MIN = 60_000;
const HOUR = 60 * MIN;
// Tuesday, 3 November 2026, 15:00 in the browser's time zone.
const NOW = new Date(2026, 10, 3, 15, 0, 0).getTime();

const TIMES: [label: string, ts: number][] = [
  ["20 seconds ago", NOW - 20_000],
  ["2 minutes ago", NOW - 2 * MIN],
  ["59 minutes ago", NOW - 59 * MIN],
  ["3 hours ago", NOW - 3 * HOUR],
  ["Earlier today, 00:30", new Date(2026, 10, 3, 0, 30).getTime()],
  ["Yesterday, 23:50", new Date(2026, 10, 2, 23, 50).getTime()],
  ["Three days ago", new Date(2026, 9, 31, 9, 15).getTime()],
  ["Last year", new Date(2025, 7, 14, 11, 0).getTime()],
  ["In 5 minutes", NOW + 5 * MIN],
  ["Tomorrow, 09:00", new Date(2026, 10, 4, 9, 0).getTime()],
];

const COUNTS: [number, string, string][] = [
  [0, "edge", "edges"],
  [1, "edge", "edges"],
  [2, "edge", "edges"],
  [1204, "face", "faces"],
  [3, "open design review", "open design reviews"],
];

const LENGTHS = [0, 1.005, 12.5, 25.4, -3.2, 1234.5678, -0.001];

/** What `api()` throws for a gc-server error body. */
const server = (status: number, code: string, message: string) => new ApiError(status, message, { error: { code, message } });

const ERRORS: [what: string, raw: string, e: unknown][] = [
  ["401 invalid_credentials", "invalid email or password", server(401, "invalid_credentials", "invalid email or password")],
  ["401 unauthorized", "authentication required", server(401, "unauthorized", "authentication required")],
  ["403 forbidden", "editor role required to merge", server(403, "forbidden", "editor role required to merge")],
  ["403 forbidden", "branch `main` is protected: merge through an approved design review", server(403, "forbidden", "branch `main` is protected: merge through an approved design review")],
  ["404 not_found", "document not found", server(404, "not_found", "document not found")],
  ["409 conflict", "branch head moved; retry", server(409, "conflict", "branch head moved; retry")],
  ["409 conflict", "merge has 2 unresolved conflict(s)", server(409, "conflict", "merge has 2 unresolved conflict(s)")],
  ["429 rate_limited", "too many attempts; try again in 90 s", server(429, "rate_limited", "too many attempts; try again in 90 s")],
  ["400 bad_request", "version name must be at most 200 characters", server(400, "bad_request", "version name must be at most 200 characters")],
  ["400 bad_request", "Failed to deserialize the JSON body: missing field `name`", server(400, "bad_request", "Failed to deserialize the JSON body: missing field `name`")],
  ["500 internal", "internal server error", server(500, "internal", "internal server error")],
  ["502, no body", "Bad Gateway", new ApiError(502, "Bad Gateway")],
  ["fetch TypeError", "Failed to fetch", new TypeError("Failed to fetch")],
  ["WebSocket reject", "a viewer cannot edit this document", "a viewer cannot edit this document"],
  ["Browser error", "Cannot read properties of undefined (reading 'x')", new TypeError("Cannot read properties of undefined (reading 'x')")],
];

export default function FormatSection() {
  return (
    <div className="ui-gallery-format">
      <section aria-labelledby="fmt-time">
        <h3 id="fmt-time">relativeTime and absoluteTime</h3>
        <p>
          Relative to {absoluteTime(NOW)} in locale {uiLocale()}. Hover a value for the absolute time, which is what the
          Tooltip shows in the app.
        </p>
        <table>
          <thead>
            <tr><th scope="col">Case</th><th scope="col">relativeTime(ts, now)</th><th scope="col">absoluteTime(ts)</th></tr>
          </thead>
          <tbody>
            {TIMES.map(([label, ts]) => (
              <tr key={label}>
                <td>{label}</td>
                <td><time dateTime={new Date(ts).toISOString()} title={absoluteTime(ts)}>{relativeTime(ts, NOW)}</time></td>
                <td className="ui-gallery-format-muted">{absoluteTime(ts)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="fmt-plural">
        <h3 id="fmt-plural">plural</h3>
        <p>English plural rules with the count formatted for the locale.</p>
        <ul className="ui-gallery-format-chips">
          {COUNTS.map(([n, one, other]) => <li key={`${n}-${one}`} className="ui-gallery-format-chip">{plural(n, one, other)}</li>)}
        </ul>
      </section>

      <section aria-labelledby="fmt-length">
        <h3 id="fmt-length">formatLength</h3>
        <p>Fixed decimals line up in right-aligned tabular columns. Every value is also a valid expression, so it can be pasted into a field.</p>
        <table className="ui-gallery-format-lengths">
          <thead>
            <tr>
              <th scope="col" className="ui-gallery-format-num">Input (mm)</th>
              <th scope="col" className="ui-gallery-format-num">formatLength(v)</th>
              <th scope="col" className="ui-gallery-format-num">formatLength(v, &quot;in&quot;)</th>
              <th scope="col" className="ui-gallery-format-num">formatLength(v, &quot;mm&quot;, 0)</th>
            </tr>
          </thead>
          <tbody>
            {LENGTHS.map((v) => (
              <tr key={v}>
                <td className="ui-gallery-format-num ui-gallery-format-muted"><code>{String(v)}</code></td>
                <td className="ui-gallery-format-num">{formatLength(v)}</td>
                <td className="ui-gallery-format-num">{formatLength(v, "in")}</td>
                <td className="ui-gallery-format-num">{formatLength(v, "mm", 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="fmt-errors">
        <h3 id="fmt-errors">friendlyError</h3>
        <p>Raw text stays in the log. People see what happened and what to do next.</p>
        <table>
          <thead>
            <tr><th scope="col">Source</th><th scope="col">Raw message</th><th scope="col">friendlyError(e)</th></tr>
          </thead>
          <tbody>
            {ERRORS.map(([what, raw, e], i) => (
              <tr key={i}>
                <td className="ui-gallery-format-nowrap">{what}</td>
                <td><code>{raw}</code></td>
                <td>{friendlyError(e)}</td>
              </tr>
            ))}
            <tr>
              <td className="ui-gallery-format-nowrap">404 with an override</td>
              <td><code>review not found</code>, <code>{"{ 404: \"This review was deleted.\" }"}</code></td>
              <td>{friendlyError(server(404, "not_found", "review not found"), { 404: "This review was deleted." })}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
  );
}
