/**
 * Commands and suggestions (UX-B, UX-C, UX-D): one C4 registry feeds the
 * context menu, the selection mini-toolbar, the status bar's "Next step"
 * chip and the agent catalog. The demo registers a few Component-like
 * commands (ids "gallery.*") with `when`, `suggest`, `description` and
 * `params`; pick what is "selected" and every surface follows.
 */
import { Copy, Palette, Ruler, Spline } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/Button";
import { ContextMenu } from "../../components/ContextMenu";
import { commandItems, contextMenuItems } from "../../components/contextItems";
import { Kbd } from "../../components/Kbd";
import type { MenuItem } from "../../components/menuModel";
import { Segmented, type SegmentedOption } from "../../components/Segmented";
import { StatusBar, StatusItem } from "../../components/StatusBar";
import { NextStepChip, SuggestedGroup, useNextStep } from "../../components/Suggestions";
import { toast } from "../../components/Toast";
import { listCommands } from "../../commands/catalog";
import { useCommands, useSuggestions } from "../../commands/react";
import { registry } from "../../commands/registry";
import type { Command, CommandContext, SelectionItem } from "../../commands/types";
import { Chamfer, Extrude, Fillet, Hole, LinearPattern, Mirror, Part, Revolve, ShellBody, Sketch } from "../../icons/cad/core";
import sectionCss from "./suggestions.css?inline";

export const title = "Commands and suggestions";
export const order = 21;

type Pick = "nothing" | "profile" | "face" | "cylinder" | "edges" | "body";

const PICKS: SegmentedOption[] = [
  { value: "nothing", label: "Empty studio" },
  { value: "profile", label: "Closed profile" },
  { value: "face", label: "Planar face" },
  { value: "cylinder", label: "Cylindrical face" },
  { value: "edges", label: "2 edges" },
  { value: "body", label: "Part" },
];

const SELECTIONS: Record<Pick, { items: SelectionItem[]; title: string }> = {
  nothing: { items: [], title: "Component 1" },
  profile: { items: [{ kind: "sketch-region", ref: "region:sk1:1", label: "Sketch 1 · region 1", closed: true }], title: "Sketch 1 · region 1" },
  face: { items: [{ kind: "face", ref: "face:e1:top", label: "Top face · Extrude 1", surface: "plane" }], title: "Top face · Extrude 1" },
  cylinder: { items: [{ kind: "face", ref: "face:e1:bore", label: "Bore · Extrude 1", surface: "cylinder", diameter: 8 }], title: "Bore · Extrude 1" },
  edges: { items: [{ kind: "edge", ref: "edge:e1:1", label: "Edge of Extrude 1" }, { kind: "edge", ref: "edge:e1:2", label: "Edge of Extrude 1" }], title: "2 edges" },
  body: { items: [{ kind: "body", ref: "body:p1", label: "Part 1" }], title: "Part 1" },
};

const sel = (ctx: CommandContext) => ctx.selection ?? [];
const all = (ctx: CommandContext, kind: string, fact?: [string, unknown]) =>
  sel(ctx).length > 0 && sel(ctx).every((s) => s.kind === kind && (!fact || s[fact[0]] === fact[1]));

/** Component-like commands with the UX-C fields; real areas register theirs the same way. */
function demoCommands(ran: (label: string, args?: unknown) => void): Command[] {
  const run = (label: string) => (args?: unknown) => ran(label, args);
  return [
    {
      id: "gallery.sketch",
      label: "Sketch",
      group: "feature",
      icon: Sketch,
      shortcut: "Shift+S",
      description: "Starts a sketch on a plane or a planar face.",
      params: { plane: { type: "string", format: "ref", description: "A plane or planar face to sketch on" } },
      suggest: (c) =>
        sel(c).length === 0 && c.empty ? { score: 1, label: "Start your part: Sketch on Top", primary: true, args: { plane: "plane:top" }, reason: "The Component is empty" }
        : all(c, "face", ["surface", "plane"]) ? { score: 0.85, label: "Sketch on face", reason: "A planar face is selected" }
        : 0,
      run: run("Sketch"),
    },
    {
      id: "gallery.extrude",
      label: "Extrude",
      group: "feature",
      icon: Extrude,
      shortcut: "Shift+E",
      description: "Adds or removes material by pushing a profile or face along a direction.",
      params: {
        type: "object",
        properties: {
          profiles: { type: "array", items: { type: "string", format: "ref" }, minItems: 1, description: "Sketch regions or planar faces" },
          depth: { type: "string", format: "expression", default: "10 mm", description: "How far to extrude" },
          operation: { type: "string", enum: ["new", "add", "remove", "intersect"], default: "new" },
        },
        required: ["profiles"],
      },
      suggest: (c) => (all(c, "sketch-region") ? { score: 0.95, primary: true, reason: "The profile is closed" } : all(c, "face", ["surface", "plane"]) ? 0.8 : 0),
      run: run("Extrude"),
    },
    { id: "gallery.revolve", label: "Revolve", group: "feature", icon: Revolve, shortcut: "Shift+W", description: "Sweeps a profile round an axis.", suggest: (c) => (all(c, "sketch-region") ? 0.6 : 0), run: run("Revolve") },
    {
      id: "gallery.hole",
      label: "Hole",
      group: "feature",
      icon: Hole,
      shortcut: "Shift+H",
      description: "Drills simple, counterbored or countersunk holes at sketch points.",
      suggest: (c) => (all(c, "face", ["surface", "cylinder"]) ? { score: 0.75, label: "Hole or thread", reason: "A cylindrical face is selected" } : all(c, "face", ["surface", "plane"]) ? 0.7 : 0),
      run: run("Hole"),
    },
    { id: "gallery.shell", label: "Shell", group: "feature", icon: ShellBody, description: "Hollows a part, removing the picked faces.", suggest: (c) => (all(c, "face", ["surface", "plane"]) ? 0.5 : 0), run: run("Shell") },
    {
      id: "gallery.fillet",
      label: "Fillet",
      group: "feature",
      icon: Fillet,
      shortcut: "Shift+F",
      description: "Rounds the picked edges.",
      when: (c) => sel(c).length === 0 || all(c, "edge") || all(c, "face"),
      suggest: (c) => (all(c, "edge") ? { score: 0.9, primary: true, reason: "Edges are selected" } : 0),
      run: run("Fillet"),
    },
    { id: "gallery.chamfer", label: "Chamfer", group: "feature", icon: Chamfer, description: "Bevels the picked edges.", when: (c) => sel(c).length === 0 || all(c, "edge"), suggest: (c) => (all(c, "edge") ? 0.7 : 0), run: run("Chamfer") },
    {
      id: "gallery.measure",
      label: "Measure",
      group: "view",
      icon: Ruler,
      description: "Shows sizes, distances and areas of the selection.",
      suggest: (c) => (all(c, "face", ["surface", "cylinder"]) ? { score: 0.6, label: "Measure diameter" } : 0),
      run: run("Measure"),
    },
    { id: "gallery.appearance", label: "Appearance", group: "feature", icon: Palette, description: "Sets the part's material and colour.", when: (c) => all(c, "body"), suggest: (c) => (all(c, "body") ? 0.7 : 0), run: run("Appearance") },
    { id: "gallery.mirror", label: "Mirror", group: "feature", icon: Mirror, description: "Mirrors parts or features across a plane.", suggest: (c) => (all(c, "body") ? 0.6 : 0), run: run("Mirror") },
    { id: "gallery.pattern", label: "Linear pattern", group: "feature", icon: LinearPattern, description: "Repeats parts or features along a direction.", suggest: (c) => (all(c, "body") ? 0.5 : 0), run: run("Linear pattern") },
    { id: "gallery.tangent", label: "Select tangent edges", group: "select", icon: Spline, description: "Adds the edges tangent to the selection.", when: (c) => all(c, "edge"), run: run("Select tangent edges") },
  ];
}

export default function SuggestionsSection() {
  const [pick, setPick] = useState<Pick>("edges");
  const [hidden, setHidden] = useState(false);
  const ran = (label: string, args?: unknown) => toast({ title: `Ran ${label}`, description: args ? JSON.stringify(args) : undefined, tone: "success" });
  useCommands("tab", demoCommands(ran), []);

  const selection = SELECTIONS[pick];
  const ctx = useMemo<CommandContext>(() => ({ selection: selection.items, empty: pick === "nothing" }), [selection, pick]);
  const suggestions = useSuggestions("tab", ctx, 3);
  const next = useNextStep("tab", ctx, pick);
  // The demo commands register after the first render: follow the registry.
  const version = useSyncExternalStore(registry.subscribe, registry.getVersion);
  const catalog = useMemo(() => listCommands({ within: "tab", ctx, applicableOnly: true }).filter((c) => c.id.startsWith("gallery.")), [ctx, version]);

  const menuItems = (): MenuItem[] => [
    { kind: "header", title: selection.title, subtitle: selection.items.length ? `${selection.items.length} selected` : "Nothing selected", leading: pick === "body" ? <Part size={16} /> : undefined },
    ...contextMenuItems({
      suggested: { scope: "tab", ctx },
      actions: commandItems(["gallery.fillet", "gallery.chamfer", "gallery.tangent", "gallery.measure"], { ctx }),
      dedupe: true,
      standard: {
        rename: () => toast({ title: "Rename starts in place (F2)" }),
        copyName: selection.title,
        visibility: { hidden, toggle: () => setHidden((h) => !h) },
        help: () => toast({ title: "Opens the help topic (C7 openHelp)" }),
        remove: () => toast({ title: `${selection.title} deleted`, action: { label: "Undo", run: () => toast({ title: "Restored", tone: "success" }) } }),
      },
    }),
  ];

  return (
    <div className="gs">
      <style>{sectionCss}</style>
      <p className="gs-note">
        Commands carry <code>icon</code>, <code>description</code>, <code>keywords</code>, <code>when(ctx)</code>, <code>suggest(ctx)</code> and{" "}
        <code>params</code>. <code>useSuggestions(scope, ctx, limit)</code> ranks the applicable ones; menus call <code>contextMenuItems()</code>; agents read{" "}
        <code>listCommands()</code> and call <code>runCommand(id, args)</code>.
      </p>
      <div className="gs-row">
        <span className="gs-label">Selected</span>
        <Segmented aria-label="What is selected" options={PICKS} value={pick} onValueChange={(v) => setPick(v as Pick)} size={24} />
      </div>

      <div className="gs-grid">
        <section className="gs-card" aria-label="Context menu">
          <h3 className="gs-h">Context menu</h3>
          <p className="gs-note">
            Suggested first (at most 3), then the object's own actions, then Rename, Copy name, Hide, How this tool works and Delete. Right-click the model, long-press on
            touch, or focus it and press <Kbd shortcut="Shift+F10" /> or the menu key.
          </p>
          <ContextMenu items={menuItems} label={`Actions for ${selection.title}`}>
            <div className="gs-model" tabIndex={0} data-testid="gs-model" aria-label={`${selection.title}. Press Shift+F10 for actions.`}>
              <Part size={40} strokeWidth={1.25} />
              <span>{selection.title}</span>
              {hidden && <span className="gs-muted">hidden</span>}
            </div>
          </ContextMenu>
        </section>

        <section className="gs-card" aria-label="Selection mini-toolbar">
          <h3 className="gs-h">Selection mini-toolbar and empty states</h3>
          <p className="gs-note">Icons only beside the selection (names and reasons in tooltips); labelled buttons where there is room. The primary suggestion is filled.</p>
          <div className="gs-mini" role="toolbar" aria-label="Selection actions">
            <SuggestedGroup suggestions={suggestions} variant="icons" label="Suggested for the selection" />
            {!suggestions.length && <span className="gs-muted">Nothing to suggest</span>}
          </div>
          <SuggestedGroup suggestions={suggestions} />
        </section>

        <section className="gs-card gs-wide" aria-label="Next step chip">
          <h3 className="gs-h">Status bar: Next step</h3>
          <p className="gs-note">Quiet, never focused on its own, dismissible; it comes back when the selection changes.</p>
          <StatusBar
            className="gs-status"
            left={<StatusItem tone="success">Up to date</StatusItem>}
            center={<StatusItem>{selection.items.length ? selection.title : "Nothing selected"}</StatusItem>}
            right={<NextStepChip suggestion={next.suggestion} onDismiss={next.dismiss} />}
          />
        </section>

        <section className="gs-card gs-wide" aria-label="Agent catalog">
          <h3 className="gs-h">
            What an agent sees: <code>listCommands({"{"} within: "tab", ctx, applicableOnly: true {"}"})</code>
          </h3>
          <div className="gs-row">
            <Button
              size="sm"
              icon={Copy}
              onClick={() => {
                void navigator.clipboard?.writeText(JSON.stringify(listCommands(), null, 2)).then(
                  () => toast({ title: "Catalog copied", description: `${listCommands().length} commands as JSON`, tone: "success" }),
                  () => toast({ title: "Couldn't copy the catalog", tone: "warning" }),
                );
              }}
            >
              Copy the whole catalog
            </Button>
          </div>
          <pre className="gs-json" tabIndex={0} aria-label="Catalog JSON">
            {JSON.stringify(catalog, null, 2)}
          </pre>
        </section>
      </div>
    </div>
  );
}
