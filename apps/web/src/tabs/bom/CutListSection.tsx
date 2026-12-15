/**
 * The BOM tab's cut list (R6, R7-C): every frame member of every Component
 * in the document, grouped by profile, length and end cuts, then plates (end
 * caps, gussets) and the weld table, with CSV exports. The cut list sits with
 * the BOM because the shop orders and cuts from both.
 * The rows are ai-core's (weld.ts), as the agents' cut_list returns them.
 */
import { phrase } from "../../i18n";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import type { Document, PartStudio } from "../../doc/types";
import { orderedTabs } from "../../doc/types";
import { CutListTable, WeldTable } from "../../partstudio/r6/CutListTable";
import { cutCsv, studioCutList, weldCsv, type CutRow, type WeldRow } from "../../partstudio/r6/cutList";
import { serverRegen } from "../../partstudio/serverRegen";
import { Button, Collapsible } from "../../ui";
import { download, MIME, safeFileName } from "../exports";

/** Components with a frame. */
const frameStudios = (doc: Document) =>
  orderedTabs(doc).filter((t) => t.kind.type === "part_studio" && Object.values((t.kind as { features?: Record<string, { kind: string; suppressed?: boolean }> }).features ?? {}).some((f) => f.kind === "frame" && !f.suppressed));

export function CutListSection({ doc, docId, branch }: { doc: Document; docId: string | null; branch: string }) {
  const studios = frameStudios(doc);
  const key = JSON.stringify([studios.map((t) => [t.id, t.kind]), doc.variables]);
  const [list, setList] = useState<{ rows: CutRow[]; welds: WeldRow[] } | null>(null);
  useEffect(() => {
    if (!docId || !studios.length) return setList(null);
    let alive = true;
    const regen = serverRegen(docId, branch);
    void Promise.all(
      studios.map((t) =>
        // Members and volumes only: no mesh is drawn here.
        regen.regen(doc, t.id, null, null, { meshQuality: "draft" }).then(
          (r) => studioCutList(r, t.kind as PartStudio, t.name),
          () => null,
        ),
      ),
    ).then((all) => alive && setList({ rows: all.flatMap((l) => l?.rows ?? []), welds: all.flatMap((l) => l?.welds ?? []) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, branch, key]);
  const rows = list?.rows ?? [];
  if (!studios.length || !rows.length) return null;
  const members = rows.filter((r) => !r.kind || r.kind === "member").reduce((n, r) => n + r.quantity, 0);
  const plates = rows.reduce((n, r) => n + r.quantity, 0) - members;
  const save = (csv: string, what: string) => download(new Blob([csv], { type: MIME.csv }), `${safeFileName(doc.name, what)} ${what}.csv`);
  return (
    <Collapsible className="dt-bom-cutlist" title={`Cut list · ${members} member${members === 1 ? "" : "s"}${plates ? ` · ${plates} plate${plates === 1 ? "" : "s"}` : ""}`} defaultOpen>
      <CutListTable rows={rows} caption="Cut list of frame members" />
      <WeldTable welds={list?.welds ?? []} />
      <span className="ps-r6-cutpanel-actions">
        <Button size="sm" variant="secondary" onClick={() => save(cutCsv(rows), "cut list")}>
          <Download size={14} aria-hidden="true" /> {phrase("Cut list CSV")}
        </Button>
        {(list?.welds.length ?? 0) > 0 && (
          <Button size="sm" variant="secondary" onClick={() => save(weldCsv(list!.welds), "weld table")}>
            <Download size={14} aria-hidden="true" /> {phrase("Weld table CSV")}
          </Button>
        )}
      </span>
    </Collapsible>
  );
}
