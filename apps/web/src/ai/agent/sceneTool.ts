/**
 * Assistant tool `set_showcase_scene`: lets the AI model itself create and apply
 * a custom 3D showcase scene (backdrop, ground surface, lighting mood, and
 * scale-matched contextual props) that best fits the CAD model it just built.
 *
 * Purely visual presentation — touches no CAD geometry, deferred to `tx.onCommit`
 * so it activates cleanly once the build finishes and never fires on rollback.
 */
import type { ToolDef } from "@graphicad/ai-core";
import {
  applyBuiltInStageMode,
  applyCustomShowcaseScene,
  inferBestSceneForModel,
  sanitizeSceneSpec,
  saveCustomScene,
} from "../../viewport/customScene";
import {
  BUILT_IN_CUSTOM_SCENES,
  GROUND_OPTIONS,
  LIGHTING_OPTIONS,
  PROP_OPTIONS,
  type GroundMaterialKind,
  type LightingMood,
  type PropTheme,
} from "../../viewport/showcaseStage";
import type { AgentTransaction } from "./transaction";
import { documentAway } from "./runs";

export function showcaseSceneTools(tx: AgentTransaction): ToolDef[] {
  return [
    {
      name: "set_showcase_scene",
      description:
        "Stage the 3D viewport in the showcase environment that best fits this model (backdrop sky gradient, procedural ground surface, lighting mood, and contextual scale-matched 3D props — e.g. asphalt race track for RC cars/rovers, robotics epoxy lab for robots/factory cells, walnut workbench for electronics/hardware, dark carbon showroom for flagship consumer products, warm oak desk for everyday objects, or any custom palette you design). Purely visual presentation; does not alter CAD geometry. Use mode 'auto' to pick automatically from the model, 'custom' with your bespoke colors/ground/props/lighting, or 'studio' / 'desk' / 'cad'.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          mode: {
            type: "string",
            enum: ["custom", "auto", "studio", "desk", "cad"],
            description: "Stage mode: 'custom' (design a bespoke scene tailored to this model), 'auto' (infer best scene from model), 'studio', 'desk', or 'cad' (return to engineering view). Defaults to 'custom' if scene fields are provided, else 'auto'.",
          },
          preset: {
            type: "string",
            enum: BUILT_IN_CUSTOM_SCENES.map((s) => s.id),
            description: "Optional curated preset id to start from before applying overrides.",
          },
          name: { type: "string", maxLength: 48, description: "Short evocative scene title (e.g. 'Pit Lane Twilight', 'Robotics Bay', 'Warm Oak Studio')" },
          description: { type: "string", maxLength: 180, description: "One-line reason this scene fits the model" },
          sky_top: { type: "string", description: "Top sky/backdrop color as 6-digit hex (#rrggbb)" },
          sky_mid: { type: "string", description: "Middle sky/backdrop color as 6-digit hex (#rrggbb)" },
          sky_bottom: { type: "string", description: "Horizon/lower backdrop color as 6-digit hex (#rrggbb)" },
          ground_kind: {
            type: "string",
            enum: GROUND_OPTIONS.map((g) => g.value),
            description: "Procedural ground material texture",
          },
          ground_color: { type: "string", description: "Ground surface color as 6-digit hex (#rrggbb)" },
          ground_roughness: { type: "number", minimum: 0.15, maximum: 0.98, description: "Ground surface roughness (0.2 glossy .. 0.95 matte)" },
          props: {
            type: "string",
            enum: PROP_OPTIONS.map((p) => p.value),
            description: "Scale-matched non-pickable contextual 3D props placed clear of the model",
          },
          accent_color: { type: "string", description: "Accent color (#rrggbb) for curbs, plinth halo, cutting mat, or planter details" },
          lighting: {
            type: "string",
            enum: LIGHTING_OPTIONS.map((l) => l.value),
            description: "Lighting mood",
          },
          save: { type: "boolean", description: "Also save this custom scene to the user's Scene library (default false)" },
        },
      },
      async run(args) {
        const doc = tx.doc();
        const tabNames = Object.values(doc.tabs).map((t) => t.name);
        const partNames = (tx.regen()?.bodies ?? []).map((b) => b.name).filter((n): n is string => typeof n === "string" && n.length > 0);

        const hasCustomFields =
          typeof args.name === "string" ||
          typeof args.ground_kind === "string" ||
          typeof args.props === "string" ||
          typeof args.lighting === "string" ||
          typeof args.sky_top === "string" ||
          typeof args.preset === "string";

        const mode = typeof args.mode === "string" ? args.mode : hasCustomFields ? "custom" : "auto";

        if (mode === "cad" || mode === "studio" || mode === "desk") {
          tx.onCommit(() => {
            if (!documentAway(doc.id)) applyBuiltInStageMode(mode);
          });
          return { ok: true, mode, summary: `Switched showcase stage to ${mode}.` };
        }

        const basePreset =
          (typeof args.preset === "string" ? BUILT_IN_CUSTOM_SCENES.find((p) => p.id === args.preset) : undefined) ??
          inferBestSceneForModel({ title: doc.name, tabNames, partNames });

        const spec = sanitizeSceneSpec(
          {
            id: `ai-${Date.now().toString(36)}`,
            name: typeof args.name === "string" ? args.name : basePreset.name,
            description: typeof args.description === "string" ? args.description : basePreset.description,
            skyTop: typeof args.sky_top === "string" ? args.sky_top : basePreset.skyTop,
            skyMid: typeof args.sky_mid === "string" ? args.sky_mid : basePreset.skyMid,
            skyBottom: typeof args.sky_bottom === "string" ? args.sky_bottom : basePreset.skyBottom,
            groundKind: (typeof args.ground_kind === "string" ? args.ground_kind : basePreset.groundKind) as GroundMaterialKind,
            groundColor: typeof args.ground_color === "string" ? args.ground_color : basePreset.groundColor,
            groundRoughness: typeof args.ground_roughness === "number" ? args.ground_roughness : basePreset.groundRoughness,
            props: (typeof args.props === "string" ? args.props : basePreset.props) as PropTheme,
            accentColor: typeof args.accent_color === "string" ? args.accent_color : basePreset.accentColor,
            lighting: (typeof args.lighting === "string" ? args.lighting : basePreset.lighting) as LightingMood,
            source: "ai",
          },
          basePreset,
        );

        const shouldSave = args.save === true;
        tx.onCommit(() => {
          if (documentAway(doc.id)) return;
          if (shouldSave) saveCustomScene(spec);
          applyCustomShowcaseScene(spec);
        });

        return {
          ok: true,
          mode: "custom",
          scene: {
            name: spec.name,
            ground_kind: spec.groundKind,
            props: spec.props,
            lighting: spec.lighting,
            saved: shouldSave,
          },
          summary: `Staged the model in custom scene "${spec.name}" (${spec.groundKind}, ${spec.props} props, ${spec.lighting} lighting).`,
        };
      },
    },
  ];
}
