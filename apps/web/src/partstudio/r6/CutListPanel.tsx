/**
 * The Component's Cut list panel (R6, R7-C): this studio's frame members,
 * grouped, then plates and the weld table, with CSV downloads. It shows the
 * configuration the model shows. Same rows as the agents' cut_list tool.
 */
import { phrase } from "../../i18n";
import { Download, ListOrdered } from "lucide-react";
import { Button, FloatingPanel } from "../../ui";
import { download, MIME, safeFileName } from "../../tabs/exports";
import { CutListTable, WeldTable } from "./CutListTable";
import type { CutList } from "./cutList";

export function CutListPanel({ list, studio, configuration, onClose }: { list: CutList; studio: string; configuration?: string | null; onClose(): void }) {
  const name = configuration ? `${studio} ${configuration}` : studio;
  const save = (csv: string, what: string) => download(new Blob([csv], { type: MIME.csv }), `${safeFileName(name, what)} ${what}.csv`);
  return (
    <FloatingPanel className="ps-dialog ps-r6-cutpanel" persistKey="partstudio.cut-list" title={configuration ? `Cut list · ${configuration}` : "Cut list"} icon={ListOrdered} onDone={onClose} onCancel={onClose} width={460}
      footer={
        <span className="ps-r6-cutpanel-actions">
          <Button size="sm" variant="secondary" onClick={() => save(list.csv, "cut list")}><Download size={14} aria-hidden="true" /> CSV</Button>
          {list.weld_csv && <Button size="sm" variant="secondary" onClick={() => save(list.weld_csv!, "weld table")}><Download size={14} aria-hidden="true" /> {phrase("Weld table CSV")}</Button>}
        </span>
      }>
      <CutListTable rows={list.rows} caption={`Cut list of ${name}`} />
      <WeldTable welds={list.welds} />
    </FloatingPanel>
  );
}
