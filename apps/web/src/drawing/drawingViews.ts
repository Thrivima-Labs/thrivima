import { api } from "../api/http";
import type { ViewsProvider } from "./DrawingTab";

/** Hidden-line view geometry for a drawing sheet (exact, OCCT HLR on the server). */
export const drawingViews = (docId: string, branch: string): ViewsProvider => (drawing, sheetId, sources) =>
  api("POST", `/documents/${docId}/branches/${encodeURIComponent(branch)}/drawing-views`, { drawing, sheet_id: sheetId, sources });
