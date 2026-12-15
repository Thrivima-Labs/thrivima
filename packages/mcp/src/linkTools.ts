/**
 * The version an assembly instance's part follows, over MCP: what the Source
 * panel of the Assembly tab shows and does (apps/web tabs/assembly/
 * useInstanceSource.tsx). An instance is linked to another document when its
 * source carries a `version` key: a version id pins it, `branch:<name>`
 * follows a branch, null follows that document's workspace (main). A part of
 * the assembly's own document has no version key and always follows it.
 *
 * set_instance_version rebuilds the part at the version asked for before it
 * saves anything, and says whether the part still resolves there.
 */
import { findTab, type Document, type JsonSchema, type ToolDef } from "@graphicad/ai-core";
import { RemoteDocHost } from "./docTools";
import { toRegenView } from "./host";
import { RestError, type Rest } from "./rest";

const DOC: JsonSchema = { type: "string", minLength: 1, description: "Document id of the assembly" };
const BRANCH: JsonSchema = { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" };
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

interface Source { document?: string; tab: string; part: string; configuration?: string | null; version?: string | null; document_name?: string }
interface Inst { id: string; name: string; source: Source }

const BRANCH_PIN = "branch:";
const isLinked = (s: Source) => s.version !== undefined && !!s.document;

function instanceOf(doc: Document, tabKey: unknown, key: unknown): { tab?: string; inst?: Inst; error?: string } {
  const { tab, error } = findTab(doc, tabKey, "assembly");
  if (!tab) return { error };
  const insts = ((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.instances ?? {}) as Record<string, Inst>;
  const k = String(key ?? "").trim();
  const inst = insts[k] ?? Object.values(insts).find((i) => i.name.toLowerCase() === k.toLowerCase());
  if (!inst) return { error: `No instance ${JSON.stringify(key)} in ${tab.name}; instances: ${Object.values(insts).map((i) => `${i.name} (${i.id})`).join(", ") || "none"}.` };
  return { tab: tab.id, inst };
}

type Ver = { id: string; name: string; created_at?: number };
const newest = (vs: readonly Ver[]) => vs.reduce<Ver | null>((b, v) => (!b || (v.created_at ?? 0) > (b.created_at ?? 0) ? v : b), null);

async function versionsOf(rest: Rest, document: string): Promise<{ versions: Ver[]; branches: { name: string }[] } | { error: string }> {
  try {
    const [versions, branches] = await Promise.all([rest.versions(document), rest.branches(document).catch(() => [])]);
    return { versions, branches };
  } catch (e) {
    return { error: e instanceof RestError && (e.status === 403 || e.status === 404) ? "You don't have access to the source document." : e instanceof Error ? e.message : String(e) };
  }
}

/** Where `source` resolves at a pin: its part's box, or why it does not. */
async function resolve(rest: Rest, s: Source, version: string | null): Promise<{ resolves: boolean; box?: { min: number[]; max: number[] }; reason?: string; parts?: string[] }> {
  const branch = version?.startsWith(BRANCH_PIN) ? version.slice(BRANCH_PIN.length) : "main";
  const at = version && !version.startsWith(BRANCH_PIN) ? `version:${version}` : undefined;
  try {
    const view = toRegenView(await rest.regenerate(s.document!, branch, s.tab, { ...(at ? { at } : {}), ...(s.configuration ? { configuration: s.configuration } : {}) }));
    if (!view) return { resolves: false, reason: "The server has no geometry kernel to rebuild the part." };
    const b = view.bodies.find((x) => x.id === s.part);
    if (!b) return { resolves: false, reason: "The part is not in that version.", parts: view.bodies.map((x) => x.name ?? x.id) };
    return { resolves: true, ...(b.bbox ? { box: b.bbox } : {}) };
  } catch (e) {
    const denied = e instanceof RestError && (e.status === 403 || (e.status === 404 && !/tab|version/i.test(e.message)));
    return { resolves: false, reason: denied ? "You don't have access to the source document." : e instanceof Error ? e.message : String(e) };
  }
}

export function linkTools(rest: Rest): ToolDef[] {
  return [
    {
      name: "list_instance_versions",
      description:
        "Where an assembly instance's part comes from (document, Component, part) and what it follows: a pinned version, a branch, or the workspace; with the source document's versions (dates, which is latest and current) and branches, and whether an update is available. A part of the assembly's own document always follows it.",
      parameters: obj({ document_id: DOC, branch: BRANCH, tab: { type: "string", minLength: 1, description: "Assembly tab id or name; default the only one" }, instance: { type: "string", minLength: 1, description: "Instance id or name (get_assembly)" } }, ["document_id", "instance"]),
      async run(a) {
        const host = await RemoteDocHost.open(rest, String(a.document_id), a.branch as string | undefined);
        const { inst, error } = instanceOf(host.doc(), a.tab, a.instance);
        if (!inst) return { ok: false, status: "invalid", error: error! };
        const s = inst.source;
        if (!isLinked(s)) return { ok: true, status: "read", instance: { id: inst.id, name: inst.name }, source: s, linked: false, follows: "this document" };
        const vs = await versionsOf(rest, s.document!);
        if ("error" in vs) return { ok: true, status: "read", instance: { id: inst.id, name: inst.name }, source: s, linked: true, access: false, error: vs.error };
        const latest = newest(vs.versions);
        const pin = s.version ?? null;
        const pinned = vs.versions.find((v) => v.id === pin);
        const follows = pin == null ? "workspace" : pin.startsWith(BRANCH_PIN) ? `branch ${pin.slice(BRANCH_PIN.length)}` : `version ${pinned?.name ?? "(no longer listed)"}`;
        return {
          ok: true, status: "read",
          instance: { id: inst.id, name: inst.name }, source: s, linked: true, access: true, follows,
          update_available: !!pin && !pin.startsWith(BRANCH_PIN) && !!latest && latest.id !== pin,
          versions: vs.versions.slice().sort((x, y) => (y.created_at ?? 0) - (x.created_at ?? 0)).map((v) => ({ id: v.id, name: v.name, created_at: v.created_at, latest: v.id === latest?.id, current: v.id === pin })),
          branches: vs.branches.map((b) => ({ name: b.name, pin: b.name === "main" ? null : `${BRANCH_PIN}${b.name}`, current: b.name === "main" ? pin == null : pin === `${BRANCH_PIN}${b.name}` })),
        };
      },
    },
    {
      name: "set_instance_version",
      description:
        'Switch the version an assembly instance\'s part follows: a version id or name, "latest", "workspace" (clear the pin; follow its changes), or "branch:<name>". The part is rebuilt at that version first: when it does not resolve there (gone, or no access) nothing is saved. Returns the resulting source (PartRef), whether it resolves and its size there. dry_run checks without saving. One undo step.',
      parameters: obj({
        document_id: DOC,
        branch: BRANCH,
        tab: { type: "string", minLength: 1, description: "Assembly tab id or name; default the only one" },
        instance: { type: "string", minLength: 1, description: "Instance id or name" },
        version: { type: "string", minLength: 1, description: 'Version id or name, "latest", "workspace" or "branch:<name>"' },
        dry_run: { type: "boolean", description: "Check and report without saving (default false)" },
      }, ["document_id", "instance", "version"]),
      mutates: true,
      async run(a) {
        const host = await RemoteDocHost.open(rest, String(a.document_id), a.branch as string | undefined);
        const { tab, inst, error } = instanceOf(host.doc(), a.tab, a.instance);
        if (!inst || !tab) return { ok: false, status: "invalid", error: error! };
        const s = inst.source;
        if (!isLinked(s)) return { ok: false, status: "invalid", error: `${inst.name} is a part of this document, which always follows it; there is no version to switch.` };
        const vs = await versionsOf(rest, s.document!);
        if ("error" in vs) return { ok: false, status: "refused", error: vs.error, resolves: false };
        const want = String(a.version).trim();
        let pin: string | null;
        if (want === "workspace") pin = null;
        else if (want === "latest") {
          const l = newest(vs.versions);
          if (!l) return { ok: false, status: "invalid", error: "The source document has no versions yet." };
          pin = l.id;
        } else if (want.startsWith(BRANCH_PIN)) {
          const b = want.slice(BRANCH_PIN.length);
          if (!vs.branches.some((x) => x.name === b)) return { ok: false, status: "invalid", error: `No branch ${b}; branches: ${vs.branches.map((x) => x.name).join(", ")}.` };
          pin = b === "main" ? null : want;
        } else {
          const v = vs.versions.find((x) => x.id === want) ?? vs.versions.find((x) => x.name.toLowerCase() === want.toLowerCase());
          if (!v) return { ok: false, status: "invalid", error: `No version ${JSON.stringify(want)}; versions: ${vs.versions.map((x) => x.name).join(", ") || "none"}.` };
          pin = v.id;
        }
        const source: Source = { ...s, version: pin };
        const [now, then] = await Promise.all([resolve(rest, s, s.version ?? null), resolve(rest, s, pin)]);
        const size = (b?: { min: number[]; max: number[] }) => (b ? [0, 1, 2].map((k) => Math.round((b.max[k] - b.min[k]) * 1000) / 1000) : undefined);
        const report = { instance: { id: inst.id, name: inst.name }, source, resolves: then.resolves, ...(then.reason ? { reason: then.reason } : {}), ...(then.parts ? { parts_there: then.parts } : {}), size_before: size(now.box), size_after: size(then.box) };
        if (!then.resolves) return { ok: false, status: "invalid", error: then.reason, ...report };
        if ((s.version ?? null) === pin) return { ok: true, status: "unchanged", summary: "Already follows that", ...report };
        if (a.dry_run === true) return { ok: true, status: "dry_run", summary: "Resolves there (not saved: dry run)", ...report };
        const reason = host.readOnlyReason();
        if (reason) return { ok: false, status: "refused", error: reason };
        const label = `${inst.name}: ${pin == null ? "following the workspace" : pin.startsWith(BRANCH_PIN) ? `following ${pin.slice(BRANCH_PIN.length)}` : `pinned to ${vs.versions.find((v) => v.id === pin)?.name}`}`;
        const r = await host.apply({ op: "set_entry", tab, collection: "instances", id: inst.id, value: { ...inst, source } } as never, { kind: "other", label });
        if (!r.ok) return { ok: false, status: "failed", error: r.error };
        return { ok: true, status: "applied", summary: label, ...report };
      },
    },
  ];
}

export const LINK_TOOL_NAMES = ["list_instance_versions", "set_instance_version"] as const;
