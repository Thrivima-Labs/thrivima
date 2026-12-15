/**
 * Buttons, icon buttons and shortcut chips in every variant, size and state.
 * Hover, focus and pressed are pinned with the .is-* classes from
 * pseudoStates.ts; disabled buttons show their reason on hover or focus.
 */
import { Bell, ChevronDown, Download, Eye, Grid3x3, MessageSquare, Pencil, Plus, Redo2, Share2, Trash, Undo2 } from "lucide-react";
import { Button, type ButtonSize, type ButtonVariant } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { ariaKeyshortcuts, formatShortcut, Kbd } from "../../components/Kbd";
import type { ReactNode } from "react";
import { usePseudoStates } from "../pseudoStates";
// Inlined, not imported for its side effect: the gallery's JS is dropped from production builds but a side-effect stylesheet would ship.
import sectionCss from "./buttons.css?inline";

export const title = "Buttons";
export const order = 10;

const VARIANTS: { variant: ButtonVariant; label: string; use: string }[] = [
  { variant: "primary", label: "Create review", use: "One per view: the main action" },
  { variant: "secondary", label: "Share", use: "Everything else" },
  { variant: "ghost", label: "Cancel", use: "Quiet actions, toolbars" },
  { variant: "subtle", label: "Add filter", use: "Soft fill, grouped actions" },
  { variant: "danger", label: "Delete branch", use: "Destructive confirmations" },
  { variant: "danger-subtle", label: "Discard", use: "Quiet destructive, beside the main action" },
];

const STATES = ["Default", "Hover", "Focus", "Pressed", "Disabled", "Loading"] as const;
// Forced states: the attributes ForceState's twinned rules match (a pressed control is also hovered).
const STATE_ATTRS: Partial<Record<(typeof STATES)[number], Record<`data-force-${string}`, string>>> = {
  Hover: { "data-force-hover": "" },
  Focus: { "data-force-focus": "" },
  Pressed: { "data-force-hover": "", "data-force-active": "" },
};
const SIZES: { size: ButtonSize; px: number }[] = [
  { size: "sm", px: 24 },
  { size: "md", px: 28 },
  { size: "lg", px: 32 },
  { size: "xl", px: 36 },
];
const ICON_VARIANTS = ["ghost", "subtle", "primary", "danger"] as const;
const ICON_STATES = ["Default", "Hover", "Focus", "Pressed", "Disabled"] as const;
const SHORTCUTS = ["Mod+K", "Mod+Shift+Z", "Shift+E", "F", "Shift+Digit1", "Escape", "Delete", "Alt+ArrowUp", "?"];

export default function ButtonsSection() {
  usePseudoStates();
  return (
    <div className="gx">
      <style>{sectionCss}</style>

      <h3 className="gx-h">Button: variants and states</h3>
      <p className="gx-note">
        28 px (md). A disabled button always says why: <code>disabled</code> needs a <code>disabledReason</code> (the types insist), and the button
        stays focusable so hover and Tab both show it.
      </p>
      <div className="gx-grid" style={{ gridTemplateColumns: `180px repeat(${STATES.length}, max-content)` }}>
        <span />
        {STATES.map((s) => (
          <span key={s} className="gx-col">{s}</span>
        ))}
        {VARIANTS.map(({ variant, label, use }) => (
          <Row key={variant} name={variant} use={use}>
            {STATES.map((s) => (
              <Button
                key={s}
                variant={variant}
                {...STATE_ATTRS[s]}
                disabled={s === "Disabled"}
                disabledReason="Commit or discard your changes first"
                loading={s === "Loading"}
              >
                {label}
              </Button>
            ))}
          </Row>
        ))}
      </div>

      <h3 className="gx-h">Button: sizes, icons and menus</h3>
      <div className="gx-grid" style={{ gridTemplateColumns: "180px repeat(4, max-content)" }}>
        <span />
        {SIZES.map(({ size, px }) => (
          <span key={size} className="gx-col">
            {size} · {px} px
          </span>
        ))}
        {(["primary", "secondary", "ghost"] as const).map((variant) => (
          <Row key={variant} name={variant}>
            {SIZES.map(({ size }) => (
              <Button key={size} variant={variant} size={size} icon={variant === "primary" ? Plus : variant === "secondary" ? Share2 : Download} trailingIcon={variant === "ghost" ? ChevronDown : undefined}>
                {variant === "primary" ? "New document" : variant === "secondary" ? "Share" : "Export"}
              </Button>
            ))}
          </Row>
        ))}
        <Row name="with shortcut" use="Tooltip shows the keys">
          <Button variant="secondary" icon={Undo2} shortcut="Mod+Z">Undo</Button>
          <Button variant="secondary" icon={Redo2} shortcut="Mod+Shift+Z">Redo</Button>
          <Button variant="primary" shortcut="Mod+Enter">Create review</Button>
        </Row>
      </div>

      <h3 className="gx-h">IconButton</h3>
      <p className="gx-note">The label is the accessible name, exactly; the tooltip adds the shortcut. Disabled icon buttons stay focusable.</p>
      <div className="gx-grid" style={{ gridTemplateColumns: `180px repeat(${ICON_STATES.length + 2}, 64px) max-content` }}>
        <span />
        {ICON_STATES.map((s) => (
          <span key={s} className="gx-col">{s}</span>
        ))}
        <span className="gx-col">Toggled</span>
        <span className="gx-col">Badge</span>
        <span className="gx-col">24 · 28 · 32 px</span>
        {ICON_VARIANTS.map((variant) => (
          <Row key={variant} name={variant}>
            {ICON_STATES.map((s) => (
              <IconButton
                key={s}
                variant={variant}
                label={variant === "danger" ? "Delete" : "Edit sketch"}
                icon={variant === "danger" ? Trash : Pencil}
                shortcut={variant === "danger" ? "Delete" : "Shift+S"}
                {...STATE_ATTRS[s]}
                disabled={s === "Disabled"}
                disabledReason="Select a feature first"
              />
            ))}
            <IconButton variant={variant} label="Show grid" icon={Grid3x3} pressed={variant !== "danger"} />
            <IconButton variant={variant} label="Comments" icon={MessageSquare} badge={variant === "primary" ? 120 : 3} />
            <span className="gx-inline">
              <IconButton variant={variant} size={24} label="Hide" icon={Eye} />
              <IconButton variant={variant} size={28} label="Notifications" icon={Bell} />
              <IconButton variant={variant} size={32} label="Undo" icon={Undo2} shortcut="Mod+Z" />
            </span>
          </Row>
        ))}
      </div>

      <h3 className="gx-h">Kbd</h3>
      <p className="gx-note">Platform-aware chips: Mod is ⌘ on macOS and Ctrl elsewhere. Screen readers hear one spoken string.</p>
      <table className="gx-table">
        <thead>
          <tr>
            <th>Shortcut</th>
            <th>This platform</th>
            <th>Windows and Linux</th>
            <th>macOS</th>
            <th>Text</th>
            <th>aria-keyshortcuts</th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUTS.map((s) => (
            <tr key={s}>
              <td><code>{s}</code></td>
              <td><Kbd shortcut={s} /></td>
              <td><Kbd shortcut={s} platform="other" /></td>
              <td><Kbd shortcut={s} platform="mac" /></td>
              <td className="num">{formatShortcut(s)}</td>
              <td><code>{ariaKeyshortcuts(s)}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ name, use, children }: { name: string; use?: string; children: ReactNode }) {
  return (
    <>
      <span className="gx-rowhead">
        <span className="gx-name">{name}</span>
        {use && <span className="gx-use">{use}</span>}
      </span>
      {children}
    </>
  );
}
