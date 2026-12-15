/**
 * Overlays: tooltips, menus, context menus, popovers, toasts and dialogs.
 * One menu, three tooltips and a toast stack are pinned open so the section
 * reads at a glance; everything else opens for real (the visual script opens
 * each one).
 */
import {
  ClipboardPaste,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  GitBranch,
  Link,
  MessageSquare,
  MousePointer2,
  Pencil,
  Redo2,
  Ruler,
  Scissors,
  Settings2,
  Trash,
  Undo2,
  ChevronDown,
  Download,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { ConfirmDialog, confirmChoice, confirmDialog } from "../../components/ConfirmDialog";
import { ContextMenu, openContextMenuAt } from "../../components/ContextMenu";
import { Dialog } from "../../components/Dialog";
import { Field } from "../../components/Field";
import { IconButton } from "../../components/IconButton";
import { Input } from "../../components/Input";
import { Menu, type MenuItem } from "../../components/Menu";
import { NumberInput } from "../../components/NumberInput";
import { Popover } from "../../components/Popover";
import { Select, type SelectOption } from "../../components/Select";
import { toast, ToastRegion, ToastView } from "../../components/Toast";
import type { ToastRecord } from "../../components/toastStore";
import { Tooltip } from "../../components/Tooltip";
import { usePseudoStates } from "../pseudoStates";
// Inlined, not imported for its side effect: the gallery's JS is dropped from production builds but a side-effect stylesheet would ship.
import layoutCss from "./buttons.css?inline";
import sectionCss from "./overlays.css?inline";

export const title = "Overlays";
export const order = 20;

const done = (what: string) => () => toast({ title: what, tone: "success" });

function editItems(): MenuItem[] {
  return [
    { label: "Undo", icon: Undo2, shortcut: "Mod+Z", onSelect: done("Undone") },
    { label: "Redo", icon: Redo2, shortcut: "Mod+Shift+Z", disabled: true, disabledReason: "Nothing to redo", onSelect: done("Redone") },
    { kind: "separator" },
    { label: "Cut", icon: Scissors, shortcut: "Mod+X", onSelect: done("Cut") },
    { label: "Copy", icon: Copy, shortcut: "Mod+C", onSelect: done("Copied") },
    { label: "Paste", icon: ClipboardPaste, shortcut: "Mod+V", disabled: true, disabledReason: "Copy a feature first", onSelect: done("Pasted") },
    { kind: "separator" },
    {
      kind: "submenu",
      label: "Select",
      icon: MousePointer2,
      items: [
        { label: "Select all", shortcut: "Mod+A", onSelect: done("Selected all") },
        { label: "Select none", shortcut: "Escape", onSelect: done("Selection cleared") },
        { label: "Select other…", shortcut: "Alt+Digit1", onSelect: done("Select other") },
      ],
    },
    { label: "Rename", icon: Pencil, shortcut: "F2", onSelect: done("Renamed") },
    { kind: "separator" },
    { label: "Delete", icon: Trash, shortcut: "Delete", danger: true, onSelect: () => toast({ title: "Extrude 1 deleted", action: { label: "Undo", run: done("Restored") } }) },
  ];
}

const MATERIALS: SelectOption[] = ["Aluminium 6061", "Steel 1018", "Stainless 304", "ABS", "PLA", "Nylon PA12"].map((m) => ({ value: m, label: m }));
const LENGTH_UNITS: SelectOption[] = [
  { value: "mm", label: "Millimetre" },
  { value: "cm", label: "Centimetre" },
  { value: "m", label: "Metre" },
  { value: "in", label: "Inch" },
  { value: "ft", label: "Foot" },
];
const ANGLE_UNITS: SelectOption[] = [
  { value: "deg", label: "Degree" },
  { value: "rad", label: "Radian" },
];

const TOASTS: ToastRecord[] = [
  { id: -1, title: "Document saved", tone: "success", duration: Infinity, open: true },
  { id: -2, title: "Extrude 1 deleted", description: "Its 2 dependent features are suppressed.", tone: "neutral", duration: Infinity, open: true, action: { label: "Undo", run: () => {} } },
  { id: -3, title: "Export failed", description: "The server could not write the STEP file. Try again.", tone: "danger", duration: Infinity, open: true, action: { label: "Retry", run: () => {} } },
  { id: -4, title: "Sketch 2 is under-defined", description: "4 degrees of freedom remain.", tone: "warning", duration: Infinity, open: true },
];

export default function OverlaysSection() {
  usePseudoStates();
  return (
    <div className="gx">
      <style>{layoutCss}</style>
      <style>{sectionCss}</style>
      <div className="gx-cards">
        <TooltipCard />
        <MenuCard />
        <ContextMenuCard />
        <ToastCard />
        <DialogCard />
        <PopoverCard />
        <HeaderCard />
      </div>
    </div>
  );
}

function Card({ title, note, children, className }: { title: string; note: string; children: ReactNode; className?: string }) {
  return (
    <section className={className ? `gx-card ${className}` : "gx-card"} aria-label={title}>
      <h3 className="gx-h">{title}</h3>
      <p className="gx-note">{note}</p>
      {children}
    </section>
  );
}

function TooltipCard() {
  return (
    <Card title="Tooltip" note="400 ms delay, 100 ms between triggers; opens on keyboard focus too, never on touch.">
      <div className="gx-pinned-tips">
        <Tooltip open content="Undo" shortcut="Mod+Z" side="top">
          <Button variant="ghost" icon={Undo2} aria-label="Undo" />
        </Tooltip>
        <Tooltip open content="Extrude" shortcut="Shift+E" description="Add or remove material along a direction" side="bottom">
          <Button variant="secondary">Extrude</Button>
        </Tooltip>
        {/* Pinned here; the button's own reason tooltip opens in the same place on hover and focus. */}
        <Tooltip open content="Resolve the 2 conflicts first" side="top">
          <Button variant="primary" disabled disabledReason="Resolve the 2 conflicts first" tooltipSide="top">Merge into main</Button>
        </Tooltip>
      </div>
      <p className="gx-note">Hover or tab through this toolbar:</p>
      <div className="gx-toolbar" role="toolbar" aria-label="Tooltip demo">
        <IconButton size={32} label="Undo" icon={Undo2} shortcut="Mod+Z" />
        <IconButton size={32} label="Redo" icon={Redo2} shortcut="Mod+Shift+Z" disabled disabledReason="Nothing to redo" />
        <span className="gx-toolbar-sep" />
        <IconButton size={32} label="Measure" icon={Ruler} shortcut="M" description="Distance, angle and area between picks" />
        <IconButton size={32} label="Hide" icon={EyeOff} shortcut="H" />
        <IconButton size={32} label="Show all" icon={Eye} shortcut="Shift+H" pressed />
        <span className="gx-toolbar-sep" />
        <IconButton size={32} label="Comments" icon={MessageSquare} badge={4} />
      </div>
    </Card>
  );
}

function MenuCard() {
  const [grid, setGrid] = useState(true);
  const [planes, setPlanes] = useState(true);
  const [projection, setProjection] = useState("auto");
  const [display, setDisplay] = useState("shaded-edges");
  const viewItems = (): MenuItem[] => [
    { kind: "label", label: "Show" },
    { kind: "checkbox", label: "Origin planes", checked: planes, onCheckedChange: setPlanes },
    { kind: "checkbox", label: "Grid", checked: grid, shortcut: "G", onCheckedChange: setGrid },
    { kind: "checkbox", label: "Sketch dimensions", checked: false, disabled: true, disabledReason: "Open a sketch to show its dimensions", onCheckedChange: () => {} },
    { kind: "separator" },
    { kind: "label", label: "Projection" },
    ...(["auto", "perspective", "orthographic"] as const).map((v): MenuItem => ({
      kind: "radio",
      group: "projection",
      value: v,
      label: v === "auto" ? "Perspective + ortho faces" : v === "perspective" ? "Perspective" : "Orthographic",
      checked: projection === v,
      onSelect: () => setProjection(v),
    })),
    { kind: "separator" },
    {
      kind: "submenu",
      label: "Display mode",
      items: (["shaded-edges", "shaded", "wireframe", "hidden-line"] as const).map((v): MenuItem => ({
        kind: "radio",
        group: "display",
        value: v,
        label: { "shaded-edges": "Shaded with edges", shaded: "Shaded", wireframe: "Wireframe", "hidden-line": "Hidden line" }[v],
        checked: display === v,
        onSelect: () => setDisplay(v),
      })),
    },
  ];
  const moreItems: MenuItem[] = [
    { label: "Rename", icon: Pencil, shortcut: "F2", onSelect: done("Renamed") },
    { label: "Duplicate", icon: Copy, shortcut: "Mod+D", onSelect: done("Duplicated") },
    { label: "Copy link", icon: Link, onSelect: done("Link copied") },
    { kind: "separator" },
    { label: "Move to trash", icon: Trash, danger: true, onSelect: done("Moved to trash") },
  ];
  const accountItems: MenuItem[] = [
    { kind: "header", title: "Ada Lovelace", subtitle: "ada@example.com", leading: <span className="gx-avatar" aria-hidden="true">AL</span> },
    { label: "Preferences", icon: Settings2, onSelect: done("Preferences") },
    { kind: "separator" },
    { label: "Sign out", onSelect: done("Signed out") },
  ];
  const exportItems: MenuItem[] = [
    { kind: "label", label: "Component 1" },
    { label: "STEP (AP214)", disabled: true, disabledReason: "Requires a Thrivima server", onSelect: done("STEP") },
    { label: "STL", onSelect: done("STL exported") },
    { label: "3MF", onSelect: done("3MF exported") },
  ];
  return (
    <Card title="Menu" note="Opens on click, Enter, Space or ↓, never on hover. Esc or an outside click closes it and focus returns to the trigger." className="gx-card--tall">
      <div className="gx-row">
        <Menu trigger={<Button trailingIcon={ChevronDown}>View</Button>} items={viewItems} />
        <Menu trigger={<Button variant="ghost" icon={Download} trailingIcon={ChevronDown}>Export</Button>} items={exportItems} />
        <Menu trigger={<IconButton label="More actions" icon={Ellipsis} />} items={moreItems} align="end" />
        <Menu trigger={<Button variant="ghost">Account</Button>} items={accountItems} align="end" label="Account" />
      </div>
      <p className="gx-note">Pinned open (non-modal) to show icons, shortcuts, a submenu, disabled items with reasons and a danger item:</p>
      <div className="gx-pinned-menu">
        <Menu open modal={false} hideWhenDetached trigger={<Button trailingIcon={ChevronDown}>Edit</Button>} items={editItems} label="Edit (pinned)" />
      </div>
    </Card>
  );
}

function ContextMenuCard() {
  const target = useRef<HTMLButtonElement>(null);
  const [hidden, setHidden] = useState(false);
  const items = (): MenuItem[] => [
    { label: "Edit", icon: Pencil, shortcut: "Enter", onSelect: done("Editing Extrude 1") },
    { label: "Rename", shortcut: "F2", onSelect: done("Renamed") },
    { kind: "checkbox", label: "Hide", checked: hidden, shortcut: "H", onCheckedChange: setHidden },
    { label: "Suppress", onSelect: done("Suppressed") },
    { kind: "separator" },
    { kind: "submenu", label: "Insert", items: [{ label: "Sketch", onSelect: done("Sketch") }, { label: "Plane", onSelect: done("Plane") }] },
    { kind: "separator" },
    { label: "Delete", icon: Trash, shortcut: "Delete", danger: true, onSelect: done("Deleted") },
  ];
  return (
    <Card title="Context menu" note="Right-click, or long-press on touch. The canvas opens one at a point with openContextMenuAt().">
      <ContextMenu items={items}>
        <div className="gx-ctx-target" tabIndex={0}>
          Right-click here
          <span>Extrude 1{hidden ? " (hidden)" : ""}</span>
        </div>
      </ContextMenu>
      <Button
        ref={target}
        variant="secondary"
        onClick={() => {
          const r = target.current?.getBoundingClientRect();
          if (r) openContextMenuAt(r.left + r.width / 2, r.bottom + 4, items());
        }}
      >
        Open at a point
      </Button>
    </Card>
  );
}

function ToastCard() {
  const four = () => {
    for (const t of ["Sketch 1 solved", "Extrude 1 rebuilt", "Fillet 1 rebuilt", "Component up to date"]) toast({ title: t, tone: "success" });
  };
  return (
    <Card title="Toast" note="Bottom-right above the status bar; 4 s, 8 s for errors, 10 s with an action (paused while hovered or focused); at most 3." className="gx-card--tall">
      <div className="gx-row gx-wrap">
        <Button size="sm" onClick={() => toast({ title: "Link copied" })}>Neutral</Button>
        <Button size="sm" onClick={() => toast({ title: "Version V3 saved", tone: "success" })}>Success</Button>
        <Button size="sm" onClick={() => toast({ title: "Mesh has open edges", description: "STL export may not be watertight.", tone: "warning" })}>Warning</Button>
        <Button size="sm" onClick={() => toast({ title: "Could not reach the server", description: "Your changes are kept locally until it is back.", tone: "danger" })}>Error</Button>
        <Button size="sm" onClick={() => toast({ title: "Fillet 1 deleted", action: { label: "Undo", run: done("Fillet 1 restored") } })}>With Undo</Button>
        <Button size="sm" onClick={four}>Four at once</Button>
      </div>
      <p className="gx-note">Pinned stack, one per tone:</p>
      <ToastRegion className="gx-toast-stack" hotkey={[]}>
        {TOASTS.map((r) => (
          <ToastView key={r.id} record={r} onDismiss={() => {}} />
        ))}
      </ToastRegion>
    </Card>
  );
}

function DialogCard() {
  const [rename, setRename] = useState(false);
  const [settings, setSettings] = useState(false);
  const [del, setDel] = useState(false);
  const [close, setClose] = useState(false);
  const [name, setName] = useState("Bracket v2");
  const [material, setMaterial] = useState(MATERIALS[0].value);
  const [lengthUnit, setLengthUnit] = useState("mm");
  const [angleUnit, setAngleUnit] = useState("deg");
  const [places, setPlaces] = useState<number | string>(2);
  const [attempt, setAttempt] = useState(0);
  return (
    <Card title="Dialog" note="Modal, focus trapped; Esc or the scrim closes; Enter submits the form. Only for what an Undo toast cannot cover.">
      <div className="gx-row gx-wrap">
        <Button onClick={() => setRename(true)}>Rename document…</Button>
        <Button onClick={() => setSettings(true)} icon={Settings2}>Document settings</Button>
        <Button variant="danger" onClick={() => setDel(true)}>Delete branch…</Button>
        <Button onClick={() => setClose(true)}>Close review…</Button>
        <Button
          variant="ghost"
          onClick={async () => {
            const ok = await confirmDialog({ title: "Revoke this link?", description: "Anyone using it loses access at once.", confirmLabel: "Revoke link", destructive: true });
            toast({ title: ok ? "Link revoked" : "Kept the link", tone: ok ? "success" : "neutral" });
          }}
        >
          confirmDialog()
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            const c = await confirmChoice({
              title: "Exit sketch?",
              description: "Sketch 1 has changes you have not finished.",
              confirmLabel: "Finish sketch",
              cancelLabel: "Keep editing",
              tertiaryLabel: "Discard changes",
              tertiaryDestructive: true,
            });
            toast({ title: c === "confirm" ? "Sketch finished" : c === "tertiary" ? "Changes discarded" : "Still editing", tone: c === "tertiary" ? "warning" : "neutral" });
          }}
        >
          Exit sketch… (three answers)
        </Button>
      </div>

      <Dialog
        open={rename}
        onOpenChange={setRename}
        title="Rename document"
        size={400}
        onSubmit={() => {
          setRename(false);
          toast({ title: `Renamed to "${name}"`, tone: "success" });
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRename(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!name.trim()} disabledReason="Enter a name">Rename</Button>
          </>
        }
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
      </Dialog>

      <Dialog
        open={settings}
        onOpenChange={setSettings}
        title="Document settings"
        description="Units and precision apply to every tab in this document."
        footer={
          <>
            <Button variant="secondary" onClick={() => setSettings(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setSettings(false)}>Save settings</Button>
          </>
        }
      >
        <div className="gx-settings">
          <Field label="Length units">
            <Select value={lengthUnit} onValueChange={setLengthUnit} options={LENGTH_UNITS} />
          </Field>
          <Field label="Angle units">
            <Select value={angleUnit} onValueChange={setAngleUnit} options={ANGLE_UNITS} />
          </Field>
          <Field label="Decimal places" hint="Shown in dimensions and readouts.">
            <NumberInput value={places} integer min={0} max={8} onChange={(t, n) => setPlaces(n ?? t)} />
          </Field>
          <Field label="Default material">
            <Select value={material} onValueChange={setMaterial} options={MATERIALS} />
          </Field>
        </div>
      </Dialog>

      <ConfirmDialog
        open={del}
        onOpenChange={setDel}
        title="Delete branch “fillet-experiments”?"
        description="Its 14 changes are not merged into main. Deleting a branch cannot be undone."
        confirmLabel="Delete branch"
        destructive
        onConfirm={() => void toast({ title: "Branch deleted", tone: "success" })}
      />
      <ConfirmDialog
        open={close}
        onOpenChange={(o) => {
          setClose(o);
          if (!o) setAttempt(0);
        }}
        title="Close this review?"
        description="Reviewers can no longer approve it. You can reopen it later."
        confirmLabel="Close review"
        onConfirm={() =>
          new Promise<void>((resolve, reject) =>
            setTimeout(() => {
              setAttempt((n) => n + 1);
              if (attempt === 0) reject(new Error("The review changed while you were looking. Reload it and try again."));
              else resolve();
            }, 900),
          )
        }
      />
    </Card>
  );
}

function PopoverCard() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [radius, setRadius] = useState<number | string>(2);
  return (
    <Card title="Popover" note="Small inline forms: new branch, rename version, a fillet radius. Esc closes and focus returns.">
      <div className="gx-row">
        <Popover
          open={open}
          onOpenChange={setOpen}
          label="New branch"
          trigger={<Button icon={GitBranch} trailingIcon={ChevronDown}>main</Button>}
        >
          <form
            className="gx-popover-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              setOpen(false);
              toast({ title: `Branch "${name.trim()}" created`, tone: "success" });
              setName("");
            }}
          >
            <Field label="New branch from main">
              <Input placeholder="fillet-experiments" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            </Field>
            <div className="gx-row gx-end">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="sm" type="submit" variant="primary" disabled={!name.trim()} disabledReason="Name the branch first">Create branch</Button>
            </div>
          </form>
        </Popover>
        <PinnedPopover />
        <Popover label="Fillet radius" trigger={<IconButton label="Edit radius" icon={Pencil} variant="subtle" />}>
          <div className="gx-popover-form">
            <Field label="Radius">
              <NumberInput value={radius} unit="mm" min={0} onChange={(t, n) => setRadius(n ?? t)} />
            </Field>
          </div>
        </Popover>
      </div>
    </Card>
  );
}

/** A popover filled by clicking elsewhere (S3's Mirror): presses outside it do not close it; Esc and its buttons do. */
function PinnedPopover() {
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState(0);
  const first = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        label="Mirror"
        dismissOnOutsidePress={(t) => !t.closest(".gx-pick-area")}
        initialFocus={first}
        trigger={<Button>Mirror</Button>}
      >
        <div className="gx-popover-form">
          <p className="gx-note">Click the area beside the buttons to pick: the popover stays open. Esc or Done closes it.</p>
          <div className="gx-row">
            <Button ref={first} size="sm" variant="primary" onClick={() => setOpen(false)}>
              Done ({picks})
            </Button>
          </div>
        </div>
      </Popover>
      <div className="gx-pick-area" onPointerDown={() => setPicks((n) => n + 1)} role="presentation">
        Pick area ({picks})
      </div>
    </>
  );
}

/** Overlays opened from a 44 px header that clips its overflow: they portal to the body, so nothing is cut off. */
function HeaderCard() {
  const items: MenuItem[] = [
    { kind: "header", title: "Notifications", subtitle: "3 unread" },
    { label: "Ada replied in Comments", onSelect: done("Opened the thread") },
    { label: "Bob requested a review", onSelect: done("Opened the review") },
    { label: "Release Rev A approved", onSelect: done("Opened the release") },
  ];
  return (
    <Card title="Inside a clipping header" note="Menus, popovers and tooltips render into the body, so a header with overflow: hidden never cuts them off.">
      <div className="gx-clip-header" data-testid="gx-clip-header">
        <span className="gx-clip-title">Bracket</span>
        <Menu trigger={<IconButton label="Notifications" icon={MessageSquare} badge={3} />} items={items} align="end" label="Notifications" />
        <Popover label="Share" trigger={<Button size="sm" variant="primary">Share</Button>} align="end">
          <div className="gx-popover-form">
            <Field label="Invite by email">
              <Input placeholder="name@example.com" autoComplete="off" />
            </Field>
          </div>
        </Popover>
      </div>
    </Card>
  );
}
