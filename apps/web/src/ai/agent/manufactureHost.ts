/**
 * The manufacturing hand-off for the Assistant (ai-core manufacture/tools.ts):
 * cut_list, nest_sheets, frame_cut_list, print_check and instructions_pdf on
 * the document as this request has changed it. The Components come from the
 * server's rebuild with the staged ops on top (meshes and flat patterns), the
 * assemblies' poses from the app's solver, as the Manufacture dialog reads them.
 *
 * Files the tools write are downloaded: one file as itself, several written by
 * one tool call (a nesting job) as one zip, so the browser asks once.
 */
import { assemblyData, solverInput, type AssemblySolve } from "@graphicad/ai-core";
import type { ManufactureDoc, ManufactureHost } from "@graphicad/ai-core/src/manufacture";
import { zipSync } from "fflate";
import { orderedTabs, type Document } from "../../doc/types";
import { local } from "../../kernel/local";
import { download } from "../../tabs/exports";
import { deflate } from "../../tabs/manufacture/files";
import { toRegenView } from "../../tabs/manufacture/load";
import type { AgentTransaction } from "./transaction";

/** Files written in one turn of the event loop, downloaded together. */
function downloader(docName: string, save: (blob: Blob, name: string) => void = download) {
  let batch: { path: string; bytes: Uint8Array }[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const files = batch;
    batch = [];
    if (files.length === 1) {
      const f = files[0];
      save(new Blob([f.bytes as BlobPart]), f.path.split("/").pop() || f.path);
    } else if (files.length > 1) {
      const zip = zipSync(Object.fromEntries(files.map((f) => [f.path.replace(/^\/+/, ""), f.bytes])));
      save(new Blob([zip as BlobPart], { type: "application/zip" }), `${(docName || "Document").replace(/[^\w.-]+/g, "_")}-manufacturing.zip`);
    }
  };
  return (path: string, bytes: Uint8Array): string => {
    batch.push({ path, bytes });
    if (!timer) timer = setTimeout(flush, 0);
    return `downloads/${path.split("/").pop() || path}`;
  };
}

export function manufactureHostFor(tx: AgentTransaction, save?: (blob: Blob, name: string) => void): ManufactureHost {
  const doc = () => tx.doc() as Document;
  return {
    async load(need = {}): Promise<ManufactureDoc> {
      const d = doc();
      const tabs = orderedTabs(d);
      const studios: ManufactureDoc["studios"] = [];
      for (const t of tabs) {
        if (t.kind.type !== "part_studio") continue;
        const { type: _type, ...ps } = t.kind;
        void _type;
        const r = await tx.regenFull(t.id, null);
        studios.push({ id: t.id, name: t.name, ps: ps as ManufactureDoc["studios"][number]["ps"], regen: r ? toRegenView(r) : null });
      }
      const assemblies: ManufactureDoc["assemblies"] = [];
      for (const t of tabs) {
        if (t.kind.type !== "assembly") continue;
        const data = assemblyData(t.kind.collections);
        let poses: Record<string, number[]> | undefined;
        if (need.poses && Object.keys(data.instances).length) {
          try {
            poses = local.assemblySolve<AssemblySolve>(solverInput(data)).transforms;
          } catch {
            poses = undefined; // the saved transforms, with a warning in the result
          }
        }
        assemblies.push({ id: t.id, name: t.name, data, ...(poses ? { poses } : {}) });
      }
      return { name: d.name || "Document", studios, assemblies };
    },
    writeFile: downloader(doc().name, save),
    join: (dir, rel) => `${dir.replace(/\/+$/, "")}/${rel}`,
    deflate,
  };
}

