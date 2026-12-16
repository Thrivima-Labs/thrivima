/**
 * The document's import host: listens for import requests (bus.ts), shows
 * the drop overlay while a file is dragged over the document, and mounts the
 * lazily loaded dialog. Server mode passes `server`; without it every
 * request and drop explains that importing needs the server.
 */
import { FileUp } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import type { DocSession } from "../doc/session";
import { Icon, toast } from "../ui";
import { IMPORT_LOCAL_REASON, type ImportRequest, isDrawingFileName, isImportFileName, importDocument, onImportRequest, setImportDocument, takeImportFile } from "./bus";
import "../styles/import.css";

const ImportDialog = lazy(() => import("./ImportDialog"));
const DxfImportDialog = lazy(() => import("./DxfImportDialog"));

/** Where a 2D drawing goes: the Component the request came from, if any. */
function studioOf(r: ImportRequest): string | undefined {
  return r.target.kind === "studio" ? r.target.tabId : undefined;
}

export interface ImportHostProps {
  /** Server mode: where uploads go. */
  server?: { docId: string; branch: string };
  session: DocSession;
  /** Why the document cannot change (view-only). */
  readOnlyReason?: string;
  openTab: (tabId: string) => void;
  children: ReactNode;
}

function hasFiles(e: React.DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export function ImportHost(p: ImportHostProps) {
  const [req, setReq] = useState<(ImportRequest & { seq: number }) | null>(null);
  const seq = useRef(0);
  const openReq = (r: ImportRequest) => setReq({ ...r, seq: ++seq.current });
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const off = !p.server ? IMPORT_LOCAL_REASON : p.readOnlyReason;

  useEffect(() => {
    if (off) return;
    return onImportRequest((r) => openReq(r));
  }, [off]);

  const docId = p.server?.docId;
  // Set during render, before the tabs below read it (their effects run before this one's).
  if (importDocument()?.docId !== docId) setImportDocument(docId ? { docId } : null);
  useEffect(() => {
    setImportDocument(docId ? { docId } : null);
    return () => setImportDocument(null);
  }, [docId]);

  // A file chosen on the dashboard for this new document.
  useEffect(() => {
    if (!p.server || off) return;
    const f = takeImportFile(p.server.docId);
    if (f) openReq({ target: { kind: "new" }, file: f });
  }, [docId, off]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth.current = 0;
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (!f) return;
    if (off) {
      toast({ tone: "warning", title: "Can't import here", description: off });
      return;
    }
    if (!isImportFileName(f.name)) {
      toast({ tone: "warning", title: `Can't import ${f.name}`, description: "Drop a STEP (.step, .stp), IGES (.iges, .igs) or STL (.stl) model, or a DXF drawing." });
      return;
    }
    openReq({ target: { kind: "new" }, file: f });
  };

  return (
    <div
      className="im-host"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = off ? "none" : "copy";
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {p.children}
      {dragging && (
        <div className="im-drop" aria-hidden="true">
          <div className="im-drop-card" data-off={off ? "" : undefined}>
            <Icon icon={FileUp} size={24} />
            <span className="im-drop-title">{off ? "Can't import here" : "Drop to import"}</span>
            <span className="im-drop-text">{off ?? "STEP, IGES or STL: parts, meshes, or a whole assembly with every part in place."}</span>
          </div>
        </div>
      )}
      {req && p.server && (
        <Suspense fallback={null}>
          {req.file && isDrawingFileName(req.file.name) && req.target.kind !== "replace" ? (
            <DxfImportDialog
              key={req.seq}
              docId={p.server.docId}
              branch={p.server.branch}
              session={p.session}
              file={req.file}
              tabId={studioOf(req)}
              openTab={p.openTab}
              onClose={() => setReq(null)}
            />
          ) : (
            <ImportDialog
              key={req.seq}
              docId={p.server.docId}
              branch={p.server.branch}
              session={p.session}
              target={req.target}
              file={req.file}
              openTab={p.openTab}
              onClose={() => setReq(null)}
              // A drawing picked in the model dialog moves on to the drawing dialog.
              onDrawing={req.target.kind === "replace" ? undefined : (file) => openReq({ target: req.target, file })}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}
