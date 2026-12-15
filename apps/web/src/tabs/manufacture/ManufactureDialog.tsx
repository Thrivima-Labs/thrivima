/** The manufacturing hand-off dialog (lazy): six tabs over one rebuild of the document. */
import { phrase } from "../../i18n";
import { useCallback, useEffect, useState } from "react";
import type { ManufactureDoc } from "@graphicad/ai-core/src/manufacture";
import type { DocSession } from "../../doc/session";
import { Button, Dialog, Spinner, Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui";
import type { ManufactureSection } from "./bus";
import { CostSection } from "./CostSection";
import { CutSection } from "./CutSection";
import { FrameSection } from "./FrameSection";
import { InstructionsSection } from "./InstructionsSection";
import { loadManufactureDoc } from "./load";
import { NestSection } from "./NestSection";
import { PrintSection } from "./PrintSection";
import "./manufacture.css";

export interface ManufactureDialogProps {
  open: boolean;
  onClose: () => void;
  session: DocSession;
  server?: { docId: string; branch: string };
  section: ManufactureSection;
  onSection: (s: ManufactureSection) => void;
}

export default function ManufactureDialog({ open, onClose, session, server, section, onSection }: ManufactureDialogProps) {
  const [doc, setDoc] = useState<ManufactureDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    if (!server) return;
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    loadManufactureDoc(session, { ...server, poses: true, signal: ac.signal })
      .then((d) => !ac.signal.aborted && setDoc(d))
      .catch((e) => !ac.signal.aborted && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !ac.signal.aborted && setLoading(false));
    return () => ac.abort();
  }, [session, server]);
  // Rebuilt each time it opens: the document may have changed since.
  useEffect(() => (open ? load() : undefined), [open, load]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={phrase("Manufacturing hand-off")} size={800} className="mfg-dialog"
      description="What a shop or a printer needs from the model: cut lists, nested sheets, frame cuts, print checks, assembly instructions and a cost estimate."
      footer={<Button type="button" variant="ghost" size="md" onClick={load} loading={loading} data-testid="mfg-reload">{phrase("Rebuild from the model")}</Button>}>
      <div data-testid="mfg-dialog" data-ready={doc && !loading ? "true" : "false"}>
        {loading && !doc && <div className="mfg-loading"><Spinner label="Reading the model" /> {phrase("Rebuilding the parts…")}</div>}
        {error && <p className="mfg-warn" role="alert">{error}</p>}
        {doc && (
          <Tabs value={section} onValueChange={(v) => onSection(v as ManufactureSection)}>
            <TabsList size="sm">
              <TabsTrigger value="cutlist" data-testid="mfg-tab-cutlist">{phrase("Cut list")}</TabsTrigger>
              <TabsTrigger value="nest" data-testid="mfg-tab-nest">{phrase("Nesting")}</TabsTrigger>
              <TabsTrigger value="frames" data-testid="mfg-tab-frames">{phrase("Frames")}</TabsTrigger>
              <TabsTrigger value="print" data-testid="mfg-tab-print">3D print</TabsTrigger>
              <TabsTrigger value="instructions" data-testid="mfg-tab-instructions">{phrase("Instructions")}</TabsTrigger>
              <TabsTrigger value="cost" data-testid="mfg-tab-cost">{phrase("Cost")}</TabsTrigger>
            </TabsList>
            <TabsContent value="cutlist"><CutSection doc={doc} /></TabsContent>
            <TabsContent value="nest"><NestSection doc={doc} /></TabsContent>
            <TabsContent value="frames"><FrameSection doc={doc} /></TabsContent>
            <TabsContent value="print"><PrintSection doc={doc} /></TabsContent>
            <TabsContent value="instructions"><InstructionsSection doc={doc} /></TabsContent>
            <TabsContent value="cost"><CostSection doc={doc} /></TabsContent>
          </Tabs>
        )}
      </div>
    </Dialog>
  );
}
