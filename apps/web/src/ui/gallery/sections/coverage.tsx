/**
 * Icon coverage (UX-A, UX-D): every command the app registered while this
 * page was open, with its icon, flagging the ones without an icon or a
 * description and CAD glyphs that two different commands share; then every
 * CAD glyph in the app, by owner folder, flagging names used twice.
 *
 * The command list fills as you use the app in this tab: open a Component,
 * a sketch, the Assembly, Drawing, BOM and OpenSCAD tabs and the dashboard,
 * then come back to #/__ui?section=coverage. Dev builds only.
 */
import { Eraser, ImageOff, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Badge, type BadgeTone } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Kbd } from "../../components/Kbd";
import { Segmented, type SegmentedOption } from "../../components/Segmented";
import { clearSeenCommands, coverageIssues, coverageStore, installCoverageRecorder, seenCommands, type CoverageIssue, type SeenCommand } from "../../commands/coverage";
import { cadGlyphName } from "../../icons/createCadIcon";
import { Icon } from "../../icons/Icon";
import type { IconComponent } from "../../icons/types";
import sectionCss from "./coverage.css?inline";

export const title = "Icon coverage";
export const order = 6;

type Filter = "all" | "no-icon" | "no-description" | "shared-glyph";

const ISSUE_TEXT: Record<CoverageIssue["kind"], { label: string; tone: BadgeTone }> = {
  "no-icon": { label: "No icon", tone: "danger" },
  "no-description": { label: "No description", tone: "warning" },
  "shared-glyph": { label: "Shared glyph", tone: "neutral" },
};

// Every CAD glyph set in the app (plan 2.4: each lives in its owner's folder). Dev only.
const GLYPH_MODULES = import.meta.glob<Record<string, unknown>>(
  ["/src/**/icons/**/*.ts", "/src/**/icons/**/*.tsx", "!/src/**/*.test.ts", "!/src/ui/icons/*.ts", "!/src/ui/icons/*.tsx"],
  { eager: true },
);

const OWNERS: [string, string][] = [
  ["/src/ui/", "S0"],
  ["/src/viewport/", "S1"],
  ["/src/partstudio/sketch/", "S3"],
  ["/src/partstudio/", "S2"],
  ["/src/shell/", "S4"],
  ["/src/learn/", "S4"],
  ["/src/tabs/", "S5"],
  ["/src/drawing/", "S5"],
  ["/src/collab/", "S6"],
];

interface GlyphEntry {
  exportName: string;
  cadName: string;
  icon: IconComponent;
  folder: string;
}

let glyphCache: { folders: { folder: string; owner: string; glyphs: GlyphEntry[] }[]; clashes: Map<string, string[]> } | null = null;
// Built on first render, not at import, so this dev-only module stays out of production bundles.
function glyphSets() {
  if (glyphCache) return glyphCache;
  const byFolder = new Map<string, GlyphEntry[]>();
  const seenComponents = new Set<unknown>();
  const add = (folder: string, exportName: string, value: unknown) => {
    const cadName = cadGlyphName(value);
    // Index files re-export their set: list each glyph once, under the first name found for it.
    if (!cadName || seenComponents.has(value)) return;
    seenComponents.add(value);
    const list = byFolder.get(folder) ?? [];
    list.push({ exportName, cadName, icon: value as IconComponent, folder });
    byFolder.set(folder, list);
  };
  const modules = Object.entries(GLYPH_MODULES).map(([path, mod]) => ({ folder: path.replace(/^\/src\//, "").replace(/\/[^/]+$/, ""), mod }));
  // Named exports first, then glyphs that live only in a lookup table ({ coincident: … }).
  for (const { folder, mod } of modules) for (const [name, value] of Object.entries(mod)) add(folder, name, value);
  for (const { folder, mod } of modules)
    for (const [name, value] of Object.entries(mod)) {
      if (!value || typeof value !== "object" || Array.isArray(value) || cadGlyphName(value)) continue;
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) add(folder, `${name}.${key}`, inner);
    }
  const folders = [...byFolder.entries()]
    .map(([folder, glyphs]) => ({ folder, owner: OWNERS.find(([p]) => `/src/${folder}/`.startsWith(p))?.[1] ?? "?", glyphs: glyphs.sort((a, b) => a.exportName.localeCompare(b.exportName)) }))
    .sort((a, b) => a.owner.localeCompare(b.owner) || a.folder.localeCompare(b.folder));
  // Two glyphs with one name: the same export name in two sets, or one createCadIcon name (it is also a CSS class).
  const names = new Map<string, string[]>();
  for (const f of folders)
    for (const g of f.glyphs) {
      for (const key of new Set([`export ${g.exportName}`, `name "${g.cadName}"`])) names.set(key, [...(names.get(key) ?? []), f.folder]);
    }
  const clashes = new Map([...names].filter(([, where]) => where.length > 1));
  glyphCache = { folders, clashes };
  return glyphCache;
}

const FILTERS: SegmentedOption[] = [
  { value: "all", label: "All" },
  { value: "no-icon", label: "No icon" },
  { value: "no-description", label: "No description" },
  { value: "shared-glyph", label: "Shared glyph" },
];

export default function CoverageSection() {
  useEffect(() => installCoverageRecorder(), []);
  useSyncExternalStore(coverageStore.subscribe, coverageStore.getVersion);
  const [filter, setFilter] = useState<Filter>("all");
  // The gallery's own demo commands ("gallery.*") are not the app's.
  const list = seenCommands().filter((c) => !c.id.startsWith("gallery."));
  const issues = coverageIssues(list);
  const count = (k: CoverageIssue["kind"]) => list.filter((c) => issues.get(c.key)?.some((i) => i.kind === k)).length;
  const shown = filter === "all" ? list : list.filter((c) => issues.get(c.key)?.some((i) => i.kind === filter));
  const places = new Set(list.map((c) => c.where)).size;
  const { folders, clashes } = useMemo(glyphSets, []);
  const glyphCount = folders.reduce((n, f) => n + f.glyphs.length, 0);

  return (
    <div className="gc">
      <style>{sectionCss}</style>
      <p className="gc-note">
        Every command registered in this tab since it opened ({places} {places === 1 ? "place" : "places"} so far). Use the app here (Component, a sketch,
        Assembly, Drawing, BOM, OpenSCAD, the dashboards), then come back: each area adds its commands. Commands need an <code>icon</code> (UX-A) and a{" "}
        <code>description</code> for the palette and agents (UX-D). A CAD glyph shared by two different commands is listed for the designer to judge.
      </p>
      <div className="gc-summary" role="status">
        <span className="gc-stat">
          <strong className="num">{list.length}</strong> commands
        </span>
        <Badge tone={count("no-icon") ? "danger" : "success"}>{count("no-icon")} without an icon</Badge>
        <Badge tone={count("no-description") ? "warning" : "success"}>{count("no-description")} without a description</Badge>
        <Badge tone="neutral">{count("shared-glyph")} sharing a CAD glyph</Badge>
        <span className="gc-spacer" />
        <Segmented aria-label="Show" options={FILTERS} value={filter} onValueChange={(v) => setFilter(v as Filter)} size={24} />
        <Button size="sm" variant="ghost" icon={Eraser} onClick={() => clearSeenCommands()}>
          Start over
        </Button>
      </div>

      <table className="gc-table" aria-label="Registered commands">
        <thead>
          <tr>
            <th scope="col">Icon</th>
            <th scope="col">Command</th>
            <th scope="col">Id</th>
            <th scope="col">Scope</th>
            <th scope="col">Seen in</th>
            <th scope="col">Shortcut</th>
            <th scope="col" className="num">Args</th>
            <th scope="col">Checks</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <CommandRow key={c.key} c={c} issues={issues.get(c.key) ?? []} />
          ))}
          {!shown.length && (
            <tr>
              <td colSpan={8} className="gc-empty">
                {list.length ? "Nothing to flag here." : "No commands yet. Open a document in this tab, then come back."}
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h3 className="gc-h">
        CAD glyphs: {glyphCount} in {folders.length} {folders.length === 1 ? "set" : "sets"}
      </h3>
      <p className="gc-note">
        Each set lives in its owner's folder (plan 2.4). One meaning per glyph: two glyphs with one name, or one glyph for two tools, need the designer.
      </p>
      {clashes.size > 0 && (
        <ul className="gc-clashes" aria-label="Names used twice">
          {[...clashes].map(([name, where]) => (
            <li key={name}>
              <TriangleAlert size={16} aria-hidden="true" /> {name} in {where.join(" and ")}
            </li>
          ))}
        </ul>
      )}
      {folders.map((f) => (
        <section key={f.folder} className="gc-set" aria-label={f.folder}>
          <h4 className="gc-set-h">
            {f.folder} <span className="gc-owner">{f.owner}</span> <span className="gc-count num">{f.glyphs.length}</span>
          </h4>
          <ul className="gc-glyphs">
            {f.glyphs.map((g) => (
              <li key={g.exportName} title={`${g.exportName} ("${g.cadName}")`}>
                <Icon icon={g.icon} size={20} />
                <span>{g.exportName}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CommandRow({ c, issues }: { c: SeenCommand; issues: CoverageIssue[] }) {
  return (
    <tr data-command={c.id} data-live={c.live ? "" : undefined}>
      <td className="gc-icon">
        {c.icon ? <Icon icon={c.icon} size={16} /> : c.iconName ? <span className="gc-iconname">{c.iconName}</span> : <ImageOff size={16} className="gc-missing" aria-label="No icon" />}
      </td>
      <td>
        <span className="gc-label">{c.label}</span>
        {c.description && <span className="gc-desc">{c.description}</span>}
      </td>
      <td>
        <code>{c.id}</code>
      </td>
      <td>{c.scope}</td>
      <td className="gc-where">{c.where}</td>
      <td>{c.shortcut ? <Kbd shortcut={c.shortcut} /> : null}</td>
      <td className="num">{c.params ?? ""}</td>
      <td className="gc-checks">
        {issues.map((i) => (
          <Badge key={i.kind} tone={ISSUE_TEXT[i.kind].tone} size="sm">
            {ISSUE_TEXT[i.kind].label}
            {i.with?.length ? `: ${i.with.join(", ")}` : ""}
          </Badge>
        ))}
        {!c.live && <span className="gc-gone">not registered now</span>}
      </td>
    </tr>
  );
}
