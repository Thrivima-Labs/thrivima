/**
 * Design tokens (plan section 2.3): colours with their resolved values,
 * the contrast pairs that tools/check-contrast.mjs enforces, computed live
 * for the current theme, then type, spacing, sizes, radii, elevation,
 * z-index, motion and the focus ring. Switch themes with the gallery header.
 */
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "../../components/Button";
import pairsSource from "../../tokens/contrast-pairs.json?raw";
// Inlined rather than imported for its side effect: production builds drop the
// dev-only gallery's JS, but would still ship a side-effect stylesheet.
import sectionCss from "./tokens.css?inline";

export const title = "Tokens";
export const order = 1;

type Rgba = [number, number, number, number];
type Kind = "text" | "control" | "focus";
interface PairSpec {
  fg: string | string[];
  bg: string | string[];
  kind: Kind;
  use: string;
  over?: string;
  /** Mixes the background into `over` at this strength first (0 to 1), as color-mix() does. */
  tint?: number;
  advisory?: boolean;
}

const PAIRS = (JSON.parse(pairsSource) as { pairs: PairSpec[] }).pairs;
const MIN: Record<Kind, number> = { text: 4.5, control: 3, focus: 3 };

const COLOUR_GROUPS: { name: string; tokens: string[] }[] = [
  { name: "Surfaces", tokens: ["--bg-app", "--bg-panel", "--bg-raised", "--bg-input", "--bg-hover", "--bg-raised-hover", "--bg-active", "--bg-selected", "--scrim"] },
  { name: "Lines and focus", tokens: ["--border-subtle", "--border", "--border-control", "--focus-ring"] },
  { name: "Text", tokens: ["--text", "--text-secondary", "--text-tertiary", "--text-disabled", "--text-on-solid"] },
  { name: "Accent", tokens: ["--accent-solid", "--accent-solid-hover", "--accent-text", "--accent-soft"] },
  { name: "Status", tokens: ["--success", "--warning", "--danger", "--merged", "--success-soft", "--warning-soft", "--danger-soft", "--merged-soft"] },
  { name: "Solid fills (white text)", tokens: ["--neutral-solid", "--success-solid", "--warning-solid", "--danger-solid", "--merged-solid"] },
  { name: "Presence", tokens: ["--presence-1", "--presence-2", "--presence-3", "--presence-4", "--presence-5", "--presence-6", "--presence-7", "--presence-8"] },
  { name: "Code editor", tokens: ["--syn-keyword", "--syn-comment", "--syn-string", "--syn-number", "--syn-module", "--syn-function", "--syn-special", "--syn-operator"] },
  { name: "Viewport (viewport-tokens.css, S1)", tokens: ["--viewport-top", "--viewport-bottom", "--part-default", "--edge", "--grid-minor", "--grid-major", "--axis-x", "--axis-y", "--axis-z", "--select", "--preselect", "--select-2", "--select-halo", "--preview-add", "--preview-remove"] },
  { name: "Orientation gyro and sketch (S1)", tokens: ["--cube-face", "--cube-border", "--cube-text", "--cube-edge", "--sk-under", "--sk-full", "--sk-over", "--sk-construction", "--sk-reference", "--sk-guide", "--sk-plane-fill"] },
];

const TYPE_SCALE: { token: string; use: string; weight?: number }[] = [
  { token: "--text-xs", use: "Badges, kbd chips, meta" },
  { token: "--text-sm", use: "Tree rows, toolbar labels, menus, status bar, field labels", weight: 500 },
  { token: "--text-md", use: "Body text and inputs; panel and dock titles at 600" },
  { token: "--text-lg", use: "Dialog and feature dialog titles", weight: 600 },
  { token: "--text-xl", use: "Section titles", weight: 600 },
  { token: "--text-2xl", use: "Page titles", weight: 600 },
  { token: "--text-3xl", use: "Dashboard and Learn H1", weight: 600 },
];

const SPACING = ["--sp-0_5", "--sp-1", "--sp-1_5", "--sp-2", "--sp-3", "--sp-4", "--sp-5", "--sp-6", "--sp-8", "--sp-10", "--sp-12"];
const CONTROLS = [
  { token: "--control-sm", use: "Dense" },
  { token: "--control-md", use: "Default" },
  { token: "--control-lg", use: "Toolbar" },
  { token: "--control-xl", use: "Primary call to action" },
];
const RADII = [
  { token: "--r-xs", use: "kbd, small chips" },
  { token: "--r-sm", use: "Inputs" },
  { token: "--r-md", use: "Buttons, rows" },
  { token: "--r-lg", use: "Menus, cards, dialog" },
  { token: "--r-xl", use: "Modals, palette" },
  { token: "--r-full", use: "Pills, avatars" },
];
const SHADOWS = [
  { token: "--shadow-sm", use: "Small raised controls" },
  { token: "--shadow-md", use: "Floating islands and dialog" },
  { token: "--shadow-lg", use: "Menus, popovers, toasts" },
  { token: "--shadow-xl", use: "Modals, palette" },
];
const LAYERS = ["--z-canvas-overlay", "--z-island", "--z-floating-dialog", "--z-dock-overlay", "--z-popover", "--z-toast", "--z-modal", "--z-tooltip"];
const MOTION = ["--dur-1", "--dur-2", "--dur-3", "--dur-4", "--dur-camera", "--ease-out", "--ease-in-out"];
const SIZES = ["--hit-min", "--row-h", "--row-h-table", "--tree-gutter", "--icon-sm", "--icon-md", "--icon-lg", "--header-h", "--toolbar-h", "--statusbar-h", "--element-tabs-h", "--rail-w", "--dock-left-w", "--dock-right-w"];

/** Passes a token to the section stylesheet, which decides how to show it. */
const tok = (name: string): CSSProperties => ({ ["--tok" as string]: `var(${name})` }) as CSSProperties;

function parseComputed(value: string): Rgba | null {
  const rgb = value.match(/^rgba?\(([^()]*)\)$/);
  if (rgb) {
    const p = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (p.length >= 3 && p.every((n) => !Number.isNaN(n))) return [p[0], p[1], p[2], p[3] ?? 1];
  }
  const srgb = value.match(/^color\(srgb ([^()]*)\)$/);
  if (srgb) {
    const p = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number);
    if (p.length >= 3) return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
  }
  return null;
}

const over = (top: Rgba, under: Rgba): Rgba => [
  top[0] * top[3] + under[0] * (1 - top[3]),
  top[1] * top[3] + under[1] * (1 - top[3]),
  top[2] * top[3] + under[2] * (1 - top[3]),
  1,
];

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The data-theme attribute, re-read whenever the gallery's theme button changes it. */
function useTheme(): string {
  const read = () => document.documentElement.dataset.theme ?? "dark";
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(read()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

interface Resolved {
  values: Record<string, string>;
  rows: PairRow[];
}

/** Resolves tokens through a probe element, so the browser does the var() and colour parsing. */
function useResolved(theme: string): [RefObject<HTMLSpanElement | null>, Resolved | null] {
  const probe = useRef<HTMLSpanElement>(null);
  const [resolved, setResolved] = useState<Resolved | null>(null);
  useEffect(() => {
    const el = probe.current;
    if (!el) return;
    const root = getComputedStyle(document.documentElement);
    const all = [
      ...COLOUR_GROUPS.flatMap((g) => g.tokens),
      ...TYPE_SCALE.flatMap((t) => [t.token, `${t.token}-lh`]),
      ...SPACING, ...CONTROLS.map((c) => c.token), ...RADII.map((r) => r.token), ...SHADOWS.map((s) => s.token),
      ...LAYERS, ...MOTION, ...SIZES, "--font-ui", "--font-mono",
    ];
    const values: Record<string, string> = {};
    for (const t of all) values[t] = root.getPropertyValue(t).trim();
    const cache = new Map<string, Rgba | null>();
    const colour = (token: string) => {
      if (!cache.has(token)) {
        el.style.color = "";
        el.style.color = `var(${token})`;
        cache.set(token, parseComputed(getComputedStyle(el).color));
      }
      return cache.get(token) ?? null;
    };
    setResolved({ values, rows: pairRows(colour) });
  }, [theme]);
  return [probe, resolved];
}

interface PairRow {
  fg: string;
  bg: string;
  /** What the background sits on, when that matters (a tint or another surface). */
  on: string | null;
  tint: number | null;
  kind: Kind;
  use: string;
  advisory: boolean;
  ratio: number | null;
}

function pairRows(colour: (token: string) => Rgba | null): PairRow[] {
  const list = (x: string | string[]) => (Array.isArray(x) ? x : [x]);
  const rows: PairRow[] = [];
  for (const p of PAIRS) {
    for (const fg of list(p.fg)) {
      for (const bg of list(p.bg)) {
        const base = colour(p.over ?? "--bg-panel");
        const app = colour("--bg-app");
        let b = colour(bg);
        let f = colour(fg);
        let ratio: number | null = null;
        if (b && f && base && app) {
          const opaqueBase = base[3] >= 1 ? base : over(base, app);
          if (p.tint != null) b = over([b[0], b[1], b[2], b[3] * p.tint], opaqueBase);
          else b = b[3] >= 1 ? b : over(b, opaqueBase);
          f = f[3] >= 1 ? f : over(f, b);
          ratio = contrast(f, b);
        }
        const on = p.tint != null || p.over ? (p.over ?? "--bg-panel") : null;
        rows.push({ fg, bg, on, tint: p.tint ?? null, kind: p.kind, use: p.use, advisory: !!p.advisory, ratio });
      }
    }
  }
  return rows;
}

function Swatch({ token, value }: { token: string; value: string }) {
  return (
    <li className="ui-tokens-swatch">
      <span className="ui-tokens-chip" style={tok(token)} aria-hidden="true" />
      <span className="ui-tokens-name ui-mono">{token}</span>
      <span className="ui-tokens-value ui-mono">{value || "unset"}</span>
    </li>
  );
}

function ContrastTable({ rows, theme }: { rows: PairRow[]; theme: string }) {
  // An unresolved token counts as failing, as it does in tools/check-contrast.mjs.
  const failing = rows.filter((r) => !r.advisory && (r.ratio === null || r.ratio < MIN[r.kind])).length;
  return (
    <>
      <p className="ui-tokens-note">
        {rows.length} pairs in {theme === "light" ? "Paper" : "Graphite"}: {failing === 0 ? "every required pair passes" : `${failing} required pair${failing === 1 ? "" : "s"} below the minimum`}.
        Text needs 4.5:1, control outlines and focus 3:1. Advisory rows are reported, not enforced.
      </p>
      <div className="ui-tokens-tablewrap">
        <table className="ui-tokens-table">
          <thead>
            <tr><th>Sample</th><th>Foreground</th><th>Background</th><th className="num">Ratio</th><th className="num">Min</th><th>Result</th><th>Use</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const min = MIN[r.kind];
              const ok = r.ratio !== null && r.ratio >= min;
              const result = ok ? "Pass" : r.advisory ? "Advisory" : "Fail";
              const bgValue = r.tint != null && r.on ? `color-mix(in srgb, var(${r.bg}) ${r.tint * 100}%, var(${r.on}))` : `var(${r.bg})`;
              const sample = { ["--tok" as string]: bgValue, ["--tok-fg" as string]: `var(${r.fg})` } as CSSProperties;
              return (
                <tr key={`${r.fg}|${r.bg}|${r.on ?? ""}|${r.tint ?? ""}`}>
                  <td>
                    {r.kind === "text"
                      ? <span className="ui-tokens-sample" style={sample}>Aa</span>
                      : <span className="ui-tokens-sample is-line" style={sample}><span /></span>}
                  </td>
                  <td className="ui-mono">{r.fg}</td>
                  <td className="ui-mono">{r.tint != null ? `${r.bg} at ${Math.round(r.tint * 100)} %` : r.bg}{r.on && <span className="ui-tokens-on"> on {r.on}</span>}</td>
                  <td className="num">{r.ratio === null ? "?" : (Math.floor(r.ratio * 100) / 100).toFixed(2)}</td>
                  <td className="num">{min}</td>
                  <td><span className={`ui-tokens-result is-${result.toLowerCase()}`}>{result}</span></td>
                  <td className="ui-tokens-use">{r.use}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function TokensSection() {
  const theme = useTheme();
  const [probe, resolved] = useResolved(theme);
  const v = resolved?.values ?? {};
  return (
    <div className="ui-tokens">
      <style>{sectionCss}</style>
      <span ref={probe} className="ui-tokens-probe" aria-hidden="true" />

      <h3 className="ui-tokens-h">Colour</h3>
      {COLOUR_GROUPS.map((g) => (
        <div key={g.name} className="ui-tokens-group">
          <h4 className="ui-caption">{g.name}</h4>
          <ul className="ui-tokens-swatches">
            {g.tokens.map((t) => <Swatch key={t} token={t} value={v[t] ?? ""} />)}
          </ul>
        </div>
      ))}

      <h3 className="ui-tokens-h">Contrast</h3>
      {resolved && <ContrastTable rows={resolved.rows} theme={theme} />}

      <h3 className="ui-tokens-h">Type</h3>
      <p className="ui-tokens-note">
        UI: <span className="ui-mono">{v["--font-ui"]?.split(",")[0]}</span>. Mono: <span className="ui-mono">{v["--font-mono"]?.split(",")[0]}</span>, only for code, expressions and the OpenSCAD editor.
      </p>
      <div className="ui-tokens-type">
        {TYPE_SCALE.map((t) => (
          <div key={t.token} className="ui-tokens-typerow">
            <span className="ui-tokens-name ui-mono">{t.token}</span>
            <span className="ui-tokens-value ui-mono">{v[t.token]} / {v[`${t.token}-lh`]}</span>
            <span className="ui-tokens-typesample" style={{ fontSize: `var(${t.token})`, lineHeight: `var(${t.token}-lh)`, fontWeight: t.weight ?? 400 }}>
              Extrude 1 · {t.use}
            </span>
          </div>
        ))}
      </div>
      <div className="ui-tokens-specimens">
        <p><span className="ui-text-md">Regular 400</span> · <span className="ui-text-md ui-medium">Medium 500</span> · <span className="ui-text-md ui-semibold">Semibold 600</span></p>
        <p className="ui-caption">Caption: sentence case at 12/600, never uppercase</p>
        <p className="ui-secondary">Secondary text for labels and meta</p>
        <p className="ui-tertiary">Tertiary text for hints</p>
        <p><code>translate([0, 0, wall]) cube([w, d, h]);</code> <kbd>Ctrl</kbd> <kbd>K</kbd></p>
        <p className="ui-tokens-numbers">
          <span>Proportional: <span>1 111.10 mm</span> <span>808.08 mm</span></span>
          <span className="num">Tabular (.num): <span>1 111.10 mm</span> <span>808.08 mm</span></span>
        </p>
      </div>

      <h3 className="ui-tokens-h">Spacing</h3>
      <ul className="ui-tokens-bars">
        {SPACING.map((t) => (
          <li key={t}><span className="ui-tokens-name ui-mono">{t}</span><span className="ui-tokens-value ui-mono">{v[t]}</span><span className="ui-tokens-bar" style={tok(t)} /></li>
        ))}
      </ul>

      <h3 className="ui-tokens-h">Control heights and sizes</h3>
      <div className="ui-tokens-controls">
        {CONTROLS.map((c) => (
          <div key={c.token} className="ui-tokens-control" style={tok(c.token)}>
            <span className="ui-mono">{c.token}</span>
            <span>{v[c.token]} · {c.use}</span>
          </div>
        ))}
      </div>
      <dl className="ui-tokens-defs">
        {SIZES.map((t) => <div key={t}><dt className="ui-mono">{t}</dt><dd className="ui-mono">{v[t]}</dd></div>)}
      </dl>

      <h3 className="ui-tokens-h">Radii</h3>
      <div className="ui-tokens-radii">
        {RADII.map((r) => (
          <figure key={r.token} className="ui-tokens-radius">
            <span style={tok(r.token)} aria-hidden="true" />
            <figcaption><span className="ui-mono">{r.token}</span> {v[r.token]}<br />{r.use}</figcaption>
          </figure>
        ))}
      </div>

      <h3 className="ui-tokens-h">Elevation</h3>
      <p className="ui-tokens-note">Docked panels use borders, never shadows.</p>
      <div className="ui-tokens-elevation">
        {SHADOWS.map((s) => (
          <figure key={s.token} className="ui-tokens-card" style={tok(s.token)}>
            <figcaption><span className="ui-mono">{s.token}</span><br />{s.use}</figcaption>
          </figure>
        ))}
      </div>

      <h3 className="ui-tokens-h">Layers and motion</h3>
      <div className="ui-tokens-columns">
        <dl className="ui-tokens-defs">{LAYERS.map((t) => <div key={t}><dt className="ui-mono">{t}</dt><dd className="ui-mono num">{v[t]}</dd></div>)}</dl>
        <dl className="ui-tokens-defs">{MOTION.map((t) => <div key={t}><dt className="ui-mono">{t}</dt><dd className="ui-mono">{v[t]}</dd></div>)}</dl>
      </div>

      <h3 className="ui-tokens-h">Focus ring</h3>
      <p className="ui-tokens-note">2 px <span className="ui-mono">--focus-ring</span> at a 2 px offset on :focus-visible; inset at -2 px inside clipping containers. The first row is drawn statically for screenshots; Tab through the second.</p>
      <div className="ui-gallery-row">
        <span className="ui-tokens-ringdemo">Ring</span>
        <span className="ui-tokens-ringdemo is-inset">Inset ring</span>
        <span className="ui-tokens-ringdemo is-field">Field</span>
      </div>
      <div className="ui-gallery-row">
        <button type="button">Button</button>
        <Button variant="primary">Primary</Button>
        <input aria-label="Focus demo input" placeholder="Input" />
        <textarea aria-label="Focus demo textarea" rows={1} placeholder="Textarea" />
        <a href="#/__ui?section=tokens">Link</a>
        <div tabIndex={0} className="ui-tokens-tabstop">tabindex=0</div>
        <div className="ui-tokens-insetlist ui-focus-inset" role="listbox" aria-label="Inset focus demo">
          <div role="option" aria-selected="false" tabIndex={0}>Row one</div>
          <div role="option" aria-selected="false" tabIndex={0}>Row two</div>
        </div>
      </div>
    </div>
  );
}
