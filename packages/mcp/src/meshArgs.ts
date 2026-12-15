import type { JsonSchema } from "@graphicad/ai-core";

/** `mesh_quality` on regenerate and capture_view: how finely the server meshes parts for display. */
export const MESH_QUALITY_ARG: JsonSchema = {
  type: "string",
  enum: ["draft", "standard", "fine"],
  description: "Display mesh: draft (coarse, unrefined, fastest), standard (default: the app's mesh, curved faces graded to well-shaped triangles), fine (half the chord error and stricter grading, for close-ups; slower)",
};
