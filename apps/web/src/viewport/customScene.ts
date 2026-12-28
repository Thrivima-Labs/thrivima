/**
 * Custom showcase scene store, pub/sub bus (syncing Viewport UI & AI Assistant),
 * saved user presets (localStorage), and AI "best-apt scene" generator.
 */
import {
  BUILT_IN_CUSTOM_SCENES,
  DESK_SPEC,
  GROUND_OPTIONS,
  LIGHTING_OPTIONS,
  PROP_OPTIONS,
  STUDIO_SPEC,
  type CustomSceneSpec,
  type GroundMaterialKind,
  type LightingMood,
  type PropTheme,
  type StageMode,
} from "./showcaseStage";

const SAVED_KEY = "graphicad.showcase.customScenes.v1";
const ACTIVE_KEY = "graphicad.showcase.activeCustom.v1";

const VALID_GROUNDS = new Set<string>(GROUND_OPTIONS.map((g) => g.value));
const VALID_PROPS = new Set<string>(PROP_OPTIONS.map((p) => p.value));
const VALID_LIGHTING = new Set<string>(LIGHTING_OPTIONS.map((l) => l.value));

const HEX_RE = /^#[0-9a-f]{6}$/i;
const cleanHex = (v: unknown, fallback: string): string =>
  typeof v === "string" && HEX_RE.test(v.trim()) ? v.trim().toLowerCase() : fallback;

export function sanitizeSceneSpec(raw: Partial<CustomSceneSpec>, fallback: CustomSceneSpec = BUILT_IN_CUSTOM_SCENES[0]): CustomSceneSpec {
  const groundKind = (typeof raw.groundKind === "string" && VALID_GROUNDS.has(raw.groundKind)
    ? raw.groundKind
    : fallback.groundKind) as GroundMaterialKind;
  const props = (typeof raw.props === "string" && VALID_PROPS.has(raw.props) ? raw.props : fallback.props) as PropTheme;
  const lighting = (typeof raw.lighting === "string" && VALID_LIGHTING.has(raw.lighting)
    ? raw.lighting
    : fallback.lighting) as LightingMood;
  const roughness =
    typeof raw.groundRoughness === "number" && Number.isFinite(raw.groundRoughness)
      ? Math.max(0.12, Math.min(0.98, raw.groundRoughness))
      : fallback.groundRoughness;
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 64) : `custom-${Date.now().toString(36)}`,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 48) : fallback.name,
    description: typeof raw.description === "string" && raw.description.trim() ? raw.description.trim().slice(0, 180) : fallback.description,
    skyTop: cleanHex(raw.skyTop, fallback.skyTop),
    skyMid: cleanHex(raw.skyMid, fallback.skyMid),
    skyBottom: cleanHex(raw.skyBottom, fallback.skyBottom),
    groundKind,
    groundColor: cleanHex(raw.groundColor, fallback.groundColor),
    ...(roughness !== undefined ? { groundRoughness: roughness } : {}),
    props,
    accentColor: cleanHex(raw.accentColor, fallback.accentColor ?? "#e27d42"),
    lighting,
    source: raw.source ?? "custom",
  };
}

// ------------------------------------------------------------------ persistence

export function listSavedScenes(): CustomSceneSpec[] {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is Partial<CustomSceneSpec> => !!x && typeof x === "object")
      .map((x) => sanitizeSceneSpec(x))
      .slice(0, 24);
  } catch {
    return [];
  }
}

export function saveCustomScene(spec: CustomSceneSpec): CustomSceneSpec[] {
  const clean = sanitizeSceneSpec({ ...spec, source: spec.source ?? "custom" });
  const existing = listSavedScenes().filter((s) => s.id !== clean.id);
  const next = [clean, ...existing].slice(0, 24);
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota errors */
  }
  busState = { ...busState, requestedMode: null, revision: busState.revision + 1 };
  notify();
  return next;
}

export function deleteCustomScene(id: string): CustomSceneSpec[] {
  const next = listSavedScenes().filter((s) => s.id !== id);
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  busState = { ...busState, requestedMode: null, revision: busState.revision + 1 };
  notify();
  return next;
}

// ------------------------------------------------------------------ live bus (syncs Viewport <-> SceneDialog <-> AI Assistant)

export interface ShowcaseBusState {
  customScene: CustomSceneSpec;
  /** Non-null when an external actor (AI tool or SceneDialog) explicitly requested a stage mode change. */
  requestedMode: StageMode | null;
  revision: number;
}

function loadInitialActive(): CustomSceneSpec {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    if (raw) return sanitizeSceneSpec(JSON.parse(raw) as Partial<CustomSceneSpec>);
  } catch {
    /* ignore */
  }
  return BUILT_IN_CUSTOM_SCENES[0];
}

let busState: ShowcaseBusState = {
  customScene: loadInitialActive(),
  requestedMode: null,
  revision: 0,
};

const listeners = new Set<(state: ShowcaseBusState) => void>();

function notify() {
  for (const fn of listeners) fn(busState);
}

export function getShowcaseBusState(): ShowcaseBusState {
  return busState;
}

export function subscribeShowcaseBus(fn: (state: ShowcaseBusState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Apply a custom scene live and switch any listening viewport into `"custom"` stage mode. */
export function applyCustomShowcaseScene(spec: CustomSceneSpec) {
  const clean = sanitizeSceneSpec(spec);
  try {
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(clean));
  } catch {
    /* ignore */
  }
  busState = { customScene: clean, requestedMode: "custom", revision: busState.revision + 1 };
  notify();
}

/** Switch any listening viewport into a built-in stage mode ("cad" | "studio" | "desk"). */
export function applyBuiltInStageMode(mode: Exclude<StageMode, "custom">) {
  busState = { ...busState, requestedMode: mode, revision: busState.revision + 1 };
  notify();
}

// ------------------------------------------------------------------ model-aware scene inference & AI generator

export interface ModelSceneContext {
  title?: string;
  partNames?: readonly string[];
  tabNames?: readonly string[];
  sizeMm?: readonly [number, number, number] | null;
}

/** Deterministic domain-matched scene picker (also used as instant fallback when AI is unavailable). */
export function inferBestSceneForModel(ctx: ModelSceneContext): CustomSceneSpec {
  const text = [ctx.title ?? "", ...(ctx.partNames ?? []), ...(ctx.tabNames ?? [])].join(" ").toLowerCase();

  if (/\b(rc|car|rover|buggy|truck|wheel|chassis|spoiler|steering|axle|bike|motorcycle|kart|formula|vehicle|bumper)\b/.test(text)) {
    return {
      ...BUILT_IN_CUSTOM_SCENES[0],
      id: "ai-track-pad",
      name: "Race Track Pad",
      description: "Matched to your vehicle model: asphalt track surface with racing curbs and sunlit rim highlights.",
      source: "ai",
    };
  }
  if (/\b(robot|cobot|arm|gripper|franka|fanuc|robotiq|comau|simready|conveyor|pallet|factory|workcell|gantry|cnc|lathe|mill|actuator|linear rail|mgn|nema)\b/.test(text)) {
    return {
      ...BUILT_IN_CUSTOM_SCENES[1],
      id: "ai-robotics-lab",
      name: "Robotics & AI Factory",
      description: "Matched to your robotics/industrial assembly: clean epoxy floor, safety bollards, and crisp bay lighting.",
      source: "ai",
    };
  }
  if (/\b(drone|quadcopter|uav|propeller|wing|aircraft|plane|glider|kite|solar|bench|gazebo|planter|outdoor|scooter)\b/.test(text)) {
    return {
      ...BUILT_IN_CUSTOM_SCENES[6],
      id: "ai-outdoor",
      name: "Outdoor Launch Terrace",
      description: "Matched to your outdoor/aerial model: open daylight concrete courtyard with architectural greenery.",
      source: "ai",
    };
  }
  if (/\b(watch|headphone|speaker|camera|lens|audio|turntable|phone|laptop|keyboard|cyber|sci-fi|helmet|trophy|ring|jewelry|luxury)\b/.test(text)) {
    return {
      ...BUILT_IN_CUSTOM_SCENES[3],
      id: "ai-showroom",
      name: "Dark Carbon Showroom",
      description: "Matched to your flagship product: moody slate plinth with warm gold halo and dramatic rim lighting.",
      source: "ai",
    };
  }
  if (/\b(pcb|raspberry|pico|arduino|esp32|sensor|bracket|mount|enclosure|case|gear|bearing|servo|motor|clamp|fixture|jig|tool|wrench)\b/.test(text)) {
    return {
      ...BUILT_IN_CUSTOM_SCENES[2],
      id: "ai-workbench",
      name: "Maker Workbench",
      description: "Matched to your mechanical/electronics build: walnut workbench with cutting mat and warm task lighting.",
      source: "ai",
    };
  }
  if (/\b(mug|cup|lamp|vase|chair|table|desk|organizer|holder|stand|bottle|teapot|kitchen|coffee|clock|box|tray)\b/.test(text)) {
    return {
      ...DESK_SPEC,
      id: "ai-oak-desk",
      name: "Warm Oak Desk",
      description: "Matched to your everyday product: warm Scandinavian oak tabletop with natural morning light.",
      source: "ai",
    };
  }
  return {
    ...STUDIO_SPEC,
    id: "ai-editorial-studio",
    name: "Editorial Studio",
    description: "Clean warm cyclorama studio backdrop with soft contact shadow.",
    source: "ai",
  };
}

/** Keyword-based fallback when user types a free-form custom scene prompt and AI is offline. */
export function inferSceneFromPrompt(prompt: string, fallback: CustomSceneSpec): CustomSceneSpec {
  const p = prompt.toLowerCase();
  const base: CustomSceneSpec = { ...fallback, id: `custom-${Date.now().toString(36)}`, source: "custom" };
  if (/night|dark|neon|cyber|midnight|black|moody/.test(p)) {
    base.skyTop = "#0b1020";
    base.skyMid = "#162038";
    base.skyBottom = "#232e4a";
    base.groundKind = "slate";
    base.groundColor = "#1f2430";
    base.lighting = /neon|cyber/.test(p) ? "neon_night" : "dramatic";
    base.props = "showroom";
    base.accentColor = /pink|magenta/.test(p) ? "#f472b6" : /green|lime/.test(p) ? "#22c55e" : /gold|amber/.test(p) ? "#eab308" : "#22d3ee";
  } else if (/sunset|desert|dune|sand|canyon|warm/.test(p)) {
    base.skyTop = "#d98a6c";
    base.skyMid = "#f0c29e";
    base.skyBottom = "#e6cfa8";
    base.groundKind = /road|asphalt|track/.test(p) ? "asphalt" : "sand";
    base.groundColor = base.groundKind === "asphalt" ? "#3b3a3d" : "#d4b483";
    base.lighting = "warm_sun";
    base.props = /track|race|road/.test(p) ? "track" : "outdoor";
    base.accentColor = "#e06d3b";
  } else if (/track|race|garage|asphalt|pit/.test(p)) {
    Object.assign(base, BUILT_IN_CUSTOM_SCENES[0], { id: base.id, source: "custom" });
  } else if (/lab|factory|cleanroom|warehouse|robot/.test(p)) {
    Object.assign(base, BUILT_IN_CUSTOM_SCENES[1], { id: base.id, source: "custom" });
  } else if (/workshop|bench|walnut|wood|oak|desk/.test(p)) {
    Object.assign(base, /oak|desk/.test(p) ? DESK_SPEC : BUILT_IN_CUSTOM_SCENES[2], { id: base.id, source: "custom" });
  } else if (/marble|gallery|museum|luxury/.test(p)) {
    base.skyTop = "#f4f2ee";
    base.skyMid = "#e7e3dc";
    base.skyBottom = "#d4cec4";
    base.groundKind = "marble";
    base.groundColor = "#ebe7e0";
    base.groundRoughness = 0.28;
    base.props = "showroom";
    base.accentColor = "#c8a45d";
    base.lighting = "studio";
  } else if (/grass|park|garden|outdoor|courtyard/.test(p)) {
    Object.assign(base, BUILT_IN_CUSTOM_SCENES[6], { id: base.id, source: "custom" });
    if (/grass|lawn|park/.test(p)) {
      base.groundKind = "grass";
      base.groundColor = "#688c52";
    }
  }
  const cleanTitle = prompt.trim().replace(/\s+/g, " ");
  base.name = cleanTitle ? cleanTitle.slice(0, 36).replace(/^./, (c) => c.toUpperCase()) : base.name;
  return sanitizeSceneSpec(base, fallback);
}

export function parseAiSceneJson(rawText: string, fallback: CustomSceneSpec): CustomSceneSpec | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const obj = JSON.parse(cleaned.slice(s, e + 1)) as Record<string, unknown>;
    return sanitizeSceneSpec(
      {
        id: `ai-${Date.now().toString(36)}`,
        name: typeof obj.name === "string" ? obj.name : fallback.name,
        description: typeof obj.description === "string" ? obj.description : fallback.description,
        skyTop: (obj.skyTop ?? obj.sky_top) as string,
        skyMid: (obj.skyMid ?? obj.sky_mid) as string,
        skyBottom: (obj.skyBottom ?? obj.sky_bottom) as string,
        groundKind: (obj.groundKind ?? obj.ground_kind) as GroundMaterialKind,
        groundColor: (obj.groundColor ?? obj.ground_color) as string,
        groundRoughness: (obj.groundRoughness ?? obj.ground_roughness) as number | undefined,
        props: obj.props as PropTheme,
        accentColor: (obj.accentColor ?? obj.accent_color) as string,
        lighting: obj.lighting as LightingMood,
        source: "ai",
      },
      fallback,
    );
  } catch {
    return null;
  }
}

interface PlatformModelItem {
  id: string;
  model?: string;
  label?: string;
  default?: boolean;
}

function pickFastModel(models: PlatformModelItem[]): string {
  if (!models.length) return "";
  const fast = models.find((m) => /flash|mini|haiku|fast|lite/i.test(`${m.id} ${m.model ?? ""} ${m.label ?? ""}`));
  return (fast ?? models.find((m) => m.default) ?? models[0])!.id;
}

/**
 * Generate a bespoke showcase scene via Thrivima's platform AI model — either
 * from a user's scene prompt or automatically tailored to the active 3D model.
 */
export async function generateCustomSceneWithAi(opts: {
  prompt?: string;
  modelContext?: ModelSceneContext;
  signal?: AbortSignal;
}): Promise<{ spec: CustomSceneSpec; source: "ai" | "local" }> {
  const modelFallback = inferBestSceneForModel(opts.modelContext ?? {});
  const fallback = opts.prompt?.trim() ? inferSceneFromPrompt(opts.prompt, modelFallback) : modelFallback;

  try {
    const modelsRes = await fetch("/api/ai/platform-models", {
      method: "GET",
      credentials: "include",
      signal: opts.signal,
    });
    const modelsJson = modelsRes.ok ? ((await modelsRes.json()) as { models?: PlatformModelItem[] }) : null;
    const model = pickFastModel(modelsJson?.models ?? []);

    const system = [
      "You are an industrial design lighting & environment director for Thrivima 3D CAD.",
      "Design the single most flattering 3D showcase environment for the user's CAD model or scene description.",
      "Return ONLY raw JSON (no markdown fences) with keys:",
      '- "name": short evocative scene name (2-4 words, max 36 chars)',
      '- "description": 1-sentence reason why this scene fits the model',
      '- "skyTop", "skyMid", "skyBottom": 3 harmonious 6-digit hex colors (#rrggbb) for the vertical studio/environment backdrop',
      `- "groundKind": one of ${GROUND_OPTIONS.map((g) => g.value).join(", ")}`,
      '- "groundColor": 6-digit hex color (#rrggbb) for the ground surface',
      '- "groundRoughness": number 0.2 to 0.95',
      `- "props": one of ${PROP_OPTIONS.map((p) => p.value).join(", ")}`,
      '- "accentColor": 6-digit hex color (#rrggbb) for curbs, plinth halo, cutting mat, or planter accents',
      `- "lighting": one of ${LIGHTING_OPTIONS.map((l) => l.value).join(", ")}`,
      "Pick colors that contrast nicely against the model without clashing.",
    ].join("\n");

    const ctx = opts.modelContext;
    const userLines: string[] = [];
    if (opts.prompt?.trim()) userLines.push(`Requested scene: ${opts.prompt.trim()}`);
    if (ctx?.title) userLines.push(`Model title: ${ctx.title}`);
    if (ctx?.partNames?.length) userLines.push(`Parts: ${ctx.partNames.slice(0, 24).join(", ")}`);
    if (ctx?.tabNames?.length) userLines.push(`Tabs: ${ctx.tabNames.slice(0, 16).join(", ")}`);
    if (ctx?.sizeMm) userLines.push(`Bounding size: ${ctx.sizeMm.map((v) => Math.round(v)).join(" × ")} mm`);
    if (!userLines.length) userLines.push("Design a warm, refined industrial design showcase scene.");

    const chatRes = await fetch("/api/platform/chat", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", accept: "application/json" },
      signal: opts.signal,
      body: JSON.stringify({
        ...(model ? { model } : {}),
        stream: false,
        temperature: 0.6,
        effort: "low",
        max_tokens: 600,
        messages: [
          { role: "system", content: system },
          { role: "user", content: userLines.join("\n") },
        ],
      }),
    });

    if (chatRes.ok) {
      const data = (await chatRes.json()) as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content ?? "";
      const parsed = parseAiSceneJson(text, fallback);
      if (parsed) return { spec: parsed, source: "ai" };
    }
  } catch (e) {
    if (opts.signal?.aborted) throw e;
  }

  return { spec: fallback, source: "local" };
}
