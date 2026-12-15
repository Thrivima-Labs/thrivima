/**
 * In-context design from the assembly (R6): Edit in context opens the
 * instance's Component with the other instances around it as context;
 * New part in context makes a Component for a new part designed against
 * the assembly, at the assembly's origin. Both store an in-context snapshot
 * in the Component (partstudio/r6/context.ts).
 *
 * On a sub-assembly, Edit in context opens its source: the assembly tab here,
 * or the other document's assembly (its workspace; the instance stays pinned
 * to its version until it is updated in Insert from another document).
 */
import { Boxes, PackagePlus } from "lucide-react";
import type { DocSession } from "../../doc/session";
import type { Document, Op } from "../../doc/types";
import { orderedTabs } from "../../doc/types";
import { local } from "../../kernel/local";
import { why as offWhy } from "../../partstudio/disabled";
import { contextsOf, newContext, setContextOp } from "../../partstudio/r6/context";
import { setActiveContext } from "../../partstudio/r6/contextState";
import { newTab, uniqueName } from "../../shell/tabs";
import { useRoute } from "../../shell/router";
import { toast, type Command, type MenuItem } from "../../ui";
import { isLinked } from "./crossDoc";
import type { Instance } from "./model";

/** The context of `instance` in `assembly` the Component already keeps, if any. */
export function existingContext(doc: Document, studio: string, assembly: string, instance: string | null): string | null {
  for (const [id, c] of Object.entries(contextsOf(doc, studio))) if (c.assembly === assembly && c.instance === instance) return id;
  return null;
}

const newId = () => `c${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36)}`;

/** Ops that start (or reopen) editing `inst` in context, and where to go. */
export function editInContext(doc: Document, assembly: string, inst: Instance): { ops: Op[]; studio: string; ctx: string } {
  const studio = inst.source.tab;
  const known = existingContext(doc, studio, assembly, inst.id);
  if (known) return { ops: [], studio, ctx: known };
  const ctx = newId();
  return { ops: [setContextOp(studio, ctx, newContext(doc, assembly, studio, inst.id))], studio, ctx };
}

/** Ops that add a Component for a new part designed in the assembly's context. */
export function newPartInContext(doc: Document, assembly: string): { ops: Op[]; studio: string; ctx: string } {
  const tabs = orderedTabs(doc);
  const t = newTab("part_studio", tabs, local.orderKeyBetween);
  t.name = uniqueName(`${doc.tabs[assembly]?.name ?? "Assembly"} part`, tabs.map((x) => x.name));
  const ctx = newId();
  return { ops: [{ op: "create_tab", tab: t }, setContextOp(t.id, ctx, newContext(doc, assembly, t.id, null))], studio: t.id, ctx };
}

export function useInContext(session: DocSession, assembly: string, selected: readonly Instance[], editReason: string | null) {
  const [route, go] = useRoute();
  const open = (r: { ops: Op[]; studio: string; ctx: string }) => {
    if (r.ops.length && !session.apply(r.ops.length === 1 ? r.ops[0] : { op: "batch", ops: r.ops })) return;
    setActiveContext(r.studio, r.ctx);
    if (route[0] === "d") go(`d/${route[1]}/${route[2] ?? "main"}/${r.studio}`);
  };
  /** A sub-assembly's source opens in its own tab (another document's in that document). */
  const openSource = (inst: Instance) => {
    const s = inst.source;
    const other = s.version !== undefined && s.document && s.document !== session.doc().id;
    if (other) {
      if (s.version) toast({ title: `Opening ${s.document_name ?? "the other document"}`, description: "Changes there reach this assembly when you update the link to a newer version (Insert from another document)." });
      go(`d/${s.document}/main/${s.tab}`);
      return;
    }
    if (route[0] === "d") go(`d/${route[1]}/${route[2] ?? "main"}/${s.tab}`);
  };
  const subWhy = (inst: Instance) => {
    const s = inst.source;
    const other = s.version !== undefined && s.document && s.document !== session.doc().id;
    return other || session.doc().tabs[s.tab]?.kind.type === "assembly" ? null : "Its assembly tab was deleted.";
  };
  const sel = selected.length === 1 ? selected[0] : null;
  const one = sel && (sel.kind ?? "part") === "part" ? sel : null;
  const subSel = sel?.kind === "assembly" ? sel : null;
  const editWhy = subSel ? subWhy(subSel) : editReason ?? (one ? (!isLinked(one.source) && session.doc().tabs[one.source.tab]?.kind.type === "part_studio" ? null : "Its part comes from another document or a deleted tab.") : "Select one part instance first.");
  const commands: Command[] = [
    {
      id: "assembly.editInContext", label: "Edit in context", group: "edit", icon: Boxes, keywords: ["in context", "top-down", "reference", "design in place"],
      description: "Opens the instance's Component with the other instances around it, to sketch on and reference their faces, edges and holes",
      enabled: () => !editWhy, disabledReason: () => editWhy,
      run: () => (subSel ? openSource(subSel) : one && open(editInContext(session.doc(), assembly, one))),
    },
    {
      id: "assembly.newPartInContext", label: "New part in context", group: "edit", icon: PackagePlus, keywords: ["in context", "top-down", "new component", "design in place"],
      description: "Adds a Component for a new part, designed against this assembly at its origin",
      enabled: () => !editReason, disabledReason: () => editReason,
      run: () => open(newPartInContext(session.doc(), assembly)),
    },
  ];
  const menuFor = (inst: Instance): MenuItem[] => {
    if (inst.kind === "assembly") return [{ label: "Edit in context", icon: Boxes, onSelect: () => openSource(inst), ...offWhy(subWhy(inst)) }];
    const why = editReason ?? (!isLinked(inst.source) && session.doc().tabs[inst.source.tab]?.kind.type === "part_studio" ? null : "Its part comes from another document or a deleted tab.");
    return [{ label: "Edit in context", icon: Boxes, onSelect: () => open(editInContext(session.doc(), assembly, inst)), ...offWhy(why) }];
  };
  return { commands, menuFor };
}
