/**
 * Showcase stage environments ("studio", "desk", and parametric "custom" scenes)
 * for Viewport.tsx.
 *
 * Lives on `scene` OUTSIDE `model`, so it never affects picking, Fit/Zoom
 * bounds, contact shadow casters, exports, or section cuts. In "cad" mode
 * (default) the entire group is hidden and the viewport renders identically to
 * standard engineering CAD mode.
 */
import * as THREE from "three";

export type StageMode = "cad" | "studio" | "desk" | "custom";

export type GroundMaterialKind =
  | "seamless"
  | "oak"
  | "walnut"
  | "asphalt"
  | "concrete"
  | "lab_tile"
  | "slate"
  | "marble"
  | "grass"
  | "sand";

export type PropTheme = "none" | "desk" | "track" | "factory" | "workbench" | "showroom" | "outdoor";

export type LightingMood = "studio" | "warm_sun" | "cool_lab" | "dramatic" | "neon_night" | "overcast";

export interface CustomSceneSpec {
  id: string;
  name: string;
  description?: string;
  skyTop: string;
  skyMid: string;
  skyBottom: string;
  groundKind: GroundMaterialKind;
  groundColor: string;
  groundRoughness?: number;
  props: PropTheme;
  accentColor?: string;
  lighting: LightingMood;
  source?: "preset" | "custom" | "ai";
}

export const STAGE_MODES: readonly { id: Exclude<StageMode, "custom">; label: string; chip: string; description: string }[] = [
  { id: "cad", label: "CAD Engineering", chip: "CAD", description: "Standard engineering view with crisp model edges, grid, and construction overlays." },
  { id: "studio", label: "Clean Studio", chip: "Studio", description: "Soft seamless studio backdrop, warm lighting, grounded contact shadow, and clean edgeless shading." },
  { id: "desk", label: "Maker Desk", chip: "Desk", description: "Warm oak tabletop with sunlit room ambiance and subtle scale-matched desk props." },
];

export const GROUND_OPTIONS: readonly { value: GroundMaterialKind; label: string }[] = [
  { value: "seamless", label: "Seamless Cyclorama" },
  { value: "oak", label: "Warm Oak Wood" },
  { value: "walnut", label: "Dark Walnut Wood" },
  { value: "asphalt", label: "Race Track Asphalt" },
  { value: "concrete", label: "Troweled Concrete" },
  { value: "lab_tile", label: "Robotics Lab Epoxy" },
  { value: "slate", label: "Dark Matte Slate" },
  { value: "marble", label: "Gallery Marble" },
  { value: "grass", label: "Outdoor Turf" },
  { value: "sand", label: "Desert Sand" },
];

export const PROP_OPTIONS: readonly { value: PropTheme; label: string }[] = [
  { value: "none", label: "Clean (No props)" },
  { value: "desk", label: "Maker Desk (mug, books, plant)" },
  { value: "track", label: "Race Track (curbs, cones, tires)" },
  { value: "factory", label: "AI Factory (bollards, pallet, crates)" },
  { value: "workbench", label: "Workshop (cutting mat, parts tray)" },
  { value: "showroom", label: "Showroom Plinth (glowing halo ring)" },
  { value: "outdoor", label: "Outdoor Courtyard (stone planters)" },
];

export const LIGHTING_OPTIONS: readonly { value: LightingMood; label: string }[] = [
  { value: "studio", label: "Soft Editorial Studio" },
  { value: "warm_sun", label: "Golden Daylight" },
  { value: "cool_lab", label: "Crisp Lab Bay" },
  { value: "dramatic", label: "Dramatic Showroom" },
  { value: "neon_night", label: "Neon Cyber Night" },
  { value: "overcast", label: "Soft Overcast" },
];

export const BUILT_IN_CUSTOM_SCENES: readonly CustomSceneSpec[] = [
  {
    id: "preset-race-track",
    name: "Race Track Pad",
    description: "Dark asphalt grid with racing curbs, cones, and golden daylight — ideal for RC cars, rovers, and vehicles.",
    skyTop: "#cfe0f5",
    skyMid: "#e8eef5",
    skyBottom: "#d6d9dd",
    groundKind: "asphalt",
    groundColor: "#33373e",
    groundRoughness: 0.88,
    props: "track",
    accentColor: "#d93025",
    lighting: "warm_sun",
    source: "preset",
  },
  {
    id: "preset-robotics-lab",
    name: "Robotics & AI Factory",
    description: "Clean epoxy lab floor with safety perimeter markings, pallets, and crisp overhead bay lighting.",
    skyTop: "#dde4ec",
    skyMid: "#e9eef3",
    skyBottom: "#cfd7e0",
    groundKind: "lab_tile",
    groundColor: "#b8c0c9",
    groundRoughness: 0.42,
    props: "factory",
    accentColor: "#e8a317",
    lighting: "cool_lab",
    source: "preset",
  },
  {
    id: "preset-workbench",
    name: "Maker Workbench",
    description: "Rich dark walnut bench with green cutting mat, parts tray, and warm task lighting for electronics & hardware.",
    skyTop: "#e6dfd5",
    skyMid: "#d9cec0",
    skyBottom: "#bfb19f",
    groundKind: "walnut",
    groundColor: "#6e4e35",
    groundRoughness: 0.62,
    props: "workbench",
    accentColor: "#2f7d57",
    lighting: "warm_sun",
    source: "preset",
  },
  {
    id: "preset-dark-showroom",
    name: "Dark Carbon Showroom",
    description: "Moody matte slate plinth with dramatic rim lighting and a subtle warm gold halo ring.",
    skyTop: "#141820",
    skyMid: "#1e2430",
    skyBottom: "#2a3140",
    groundKind: "slate",
    groundColor: "#242933",
    groundRoughness: 0.48,
    props: "showroom",
    accentColor: "#e2b05c",
    lighting: "dramatic",
    source: "preset",
  },
  {
    id: "preset-concrete-gallery",
    name: "Architectural Concrete",
    description: "Minimalist troweled concrete gallery floor under soft overcast skylight.",
    skyTop: "#e8eaec",
    skyMid: "#dfe2e5",
    skyBottom: "#cbd0d6",
    groundKind: "concrete",
    groundColor: "#a8adb3",
    groundRoughness: 0.82,
    props: "showroom",
    accentColor: "#5c6773",
    lighting: "overcast",
    source: "preset",
  },
  {
    id: "preset-neon-tech",
    name: "Neon Tech Stage",
    description: "Deep midnight backdrop with cyan-accented plinth lighting for futuristic tech & robotics.",
    skyTop: "#0a0f1c",
    skyMid: "#121c33",
    skyBottom: "#1b2742",
    groundKind: "slate",
    groundColor: "#1a2030",
    groundRoughness: 0.36,
    props: "showroom",
    accentColor: "#22d3ee",
    lighting: "neon_night",
    source: "preset",
  },
  {
    id: "preset-outdoor",
    name: "Outdoor Courtyard",
    description: "Sunlit open-air concrete terrace with architectural planters for drones, mobility & outdoor gear.",
    skyTop: "#9ec5eb",
    skyMid: "#d9e9f7",
    skyBottom: "#eae6dc",
    groundKind: "concrete",
    groundColor: "#c9c4b8",
    groundRoughness: 0.85,
    props: "outdoor",
    accentColor: "#5b7d53",
    lighting: "warm_sun",
    source: "preset",
  },
];

export const STUDIO_SPEC: CustomSceneSpec = {
  id: "builtin-studio",
  name: "Clean Studio",
  skyTop: "#f7f4ee",
  skyMid: "#ede8de",
  skyBottom: "#dfd8cb",
  groundKind: "seamless",
  groundColor: "#f4f0e8",
  groundRoughness: 0.9,
  props: "none",
  lighting: "studio",
  source: "preset",
};

export const DESK_SPEC: CustomSceneSpec = {
  id: "builtin-desk",
  name: "Maker Desk",
  skyTop: "#f3eee4",
  skyMid: "#e7dfd2",
  skyBottom: "#cfc3b0",
  groundKind: "oak",
  groundColor: "#b88e60",
  groundRoughness: 0.58,
  props: "desk",
  accentColor: "#c87354",
  lighting: "warm_sun",
  source: "preset",
};

export function specForStage(mode: StageMode, custom?: CustomSceneSpec | null): CustomSceneSpec {
  if (mode === "desk") return DESK_SPEC;
  if (mode === "custom" && custom) return custom;
  return STUDIO_SPEC;
}

export interface StageLightingParams {
  envIntensity: number;
  keyIntensity: number;
  keyColor: number;
  fillIntensity: number;
  fillColor: number;
  rimIntensity: number;
  rimColor: number;
  shadowOpacity: number;
}

export function lightingParamsFor(spec: CustomSceneSpec): StageLightingParams {
  switch (spec.lighting) {
    case "warm_sun":
      return { envIntensity: 1.18, keyIntensity: 1.9, keyColor: 0xfff5e6, fillIntensity: 0.62, fillColor: 0xe6effc, rimIntensity: 0.68, rimColor: 0xfff0d6, shadowOpacity: 0.92 };
    case "cool_lab":
      return { envIntensity: 1.15, keyIntensity: 1.75, keyColor: 0xf4f8ff, fillIntensity: 0.68, fillColor: 0xe4eef8, rimIntensity: 0.64, rimColor: 0xdcecff, shadowOpacity: 0.88 };
    case "dramatic":
      return { envIntensity: 0.72, keyIntensity: 2.25, keyColor: 0xfff4e0, fillIntensity: 0.34, fillColor: 0x9ab2d4, rimIntensity: 1.35, rimColor: 0xffd79e, shadowOpacity: 0.96 };
    case "neon_night": {
      const accent = new THREE.Color(spec.accentColor || "#22d3ee").getHex();
      return { envIntensity: 0.68, keyIntensity: 1.85, keyColor: 0xe4f0ff, fillIntensity: 0.45, fillColor: 0x6366f1, rimIntensity: 1.55, rimColor: accent, shadowOpacity: 0.96 };
    }
    case "overcast":
      return { envIntensity: 1.24, keyIntensity: 1.42, keyColor: 0xfafbfc, fillIntensity: 0.78, fillColor: 0xeef2f6, rimIntensity: 0.45, rimColor: 0xf2f4f8, shadowOpacity: 0.82 };
    case "studio":
    default:
      return { envIntensity: 1.12, keyIntensity: 1.72, keyColor: 0xffffff, fillIntensity: 0.56, fillColor: 0xf4f7fc, rimIntensity: 0.62, rimColor: 0xffffff, shadowOpacity: 0.92 };
  }
}

/** Vertical 3-stop sky/backdrop gradient texture (CanvasTexture, sRGB). */
export function showcaseBackgroundTexture(mode: Exclude<StageMode, "cad">, custom?: CustomSceneSpec | null): THREE.CanvasTexture {
  const spec = specForStage(mode, custom);
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const ctx = c.getContext("2d");
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, spec.skyTop);
    g.addColorStop(0.55, spec.skyMid);
    g.addColorStop(1, spec.skyBottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 4, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Shared soft radial edge fade alpha map so any floor blends seamlessly into the sky horizon. */
function makeRadialAlphaTexture(innerStop = 0.68): THREE.CanvasTexture {
  const ac = document.createElement("canvas");
  ac.width = 256;
  ac.height = 256;
  const actx = ac.getContext("2d");
  if (actx) {
    const g = actx.createRadialGradient(128, 128, 36, 128, 128, 126);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(innerStop, "#ffffff");
    g.addColorStop(1, "#000000");
    actx.fillStyle = g;
    actx.fillRect(0, 0, 256, 256);
  }
  const alpha = new THREE.CanvasTexture(ac);
  alpha.needsUpdate = true;
  return alpha;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function hexToRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/** Procedural tiled ground texture for any GroundMaterialKind. */
function makeGroundAlbedoTexture(kind: GroundMaterialKind, groundColor: string, accentColor?: string): THREE.CanvasTexture | null {
  if (kind === "seamless") return null;
  const size = 512;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  if (!ctx) return null;

  const [br, bg, bb] = hexToRgb(groundColor, [160, 160, 160]);
  ctx.fillStyle = `rgb(${br},${bg},${bb})`;
  ctx.fillRect(0, 0, size, size);

  if (kind === "oak" || kind === "walnut") {
    const amp = kind === "oak" ? 26 : 18;
    for (let y = 0; y < size; y++) {
      const wave =
        Math.sin(y * 0.14) * 0.45 +
        Math.sin(y * 0.47 + 1.3) * 0.25 +
        Math.sin(y * 1.13 + 2.7) * 0.15 +
        Math.sin(y * 0.035) * 0.15;
      const d = wave * amp;
      ctx.fillStyle = `rgb(${clampByte(br + d)},${clampByte(bg + d * 0.85)},${clampByte(bb + d * 0.65)})`;
      ctx.fillRect(0, y, size, 1);
    }
    ctx.globalAlpha = 0.14;
    for (let i = 0; i < 420; i++) {
      const px = (i * 73) % size;
      const py = (i * 197) % size;
      const len = 28 + (i % 70);
      ctx.fillStyle = i % 3 === 0 ? "#2c1b0e" : "#e6caa4";
      ctx.fillRect(px, py, len, 1.2);
    }
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = "#2b1b0f";
    for (const seam of [128, 256, 384]) ctx.fillRect(0, seam, size, 1.5);
    ctx.globalAlpha = 1;
  } else if (kind === "asphalt") {
    // Fine asphalt aggregate speckles + subtle subtle track lane dashes
    for (let i = 0; i < 6500; i++) {
      const x = (i * 137 + (i % 29) * 17) % size;
      const y = (i * 251 + (i % 19) * 31) % size;
      const delta = ((i * 53) % 36) - 18;
      ctx.fillStyle = `rgb(${clampByte(br + delta)},${clampByte(bg + delta)},${clampByte(bb + delta)})`;
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = "#eef2f6";
    ctx.fillRect(0, 250, size, 3);
    ctx.fillStyle = accentColor || "#d93025";
    for (let x = 0; x < size; x += 64) ctx.fillRect(x, 12, 32, 8);
    ctx.globalAlpha = 1;
  } else if (kind === "lab_tile") {
    // Cleanroom / robotics epoxy tiles with crisp seams & subtle alignment crosshairs
    ctx.strokeStyle = `rgba(${clampByte(br - 28)},${clampByte(bg - 28)},${clampByte(bb - 24)},0.45)`;
    ctx.lineWidth = 2;
    for (let p = 0; p <= size; p += 128) {
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
    ctx.strokeStyle = accentColor || "#e8a317";
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, size - 20, size - 20);
    ctx.globalAlpha = 1;
  } else if (kind === "concrete" || kind === "slate" || kind === "sand" || kind === "grass") {
    const spread = kind === "grass" ? 20 : kind === "sand" ? 16 : 14;
    for (let i = 0; i < 5000; i++) {
      const x = (i * 193 + (i % 31) * 13) % size;
      const y = (i * 317 + (i % 23) * 29) % size;
      const d = ((i * 71) % (spread * 2)) - spread;
      const w = kind === "concrete" ? 4 : 2;
      ctx.fillStyle = `rgba(${clampByte(br + d)},${clampByte(bg + d)},${clampByte(bb + d)},0.35)`;
      ctx.fillRect(x, y, w, w);
    }
    if (kind === "concrete") {
      ctx.strokeStyle = `rgba(${clampByte(br - 26)},${clampByte(bg - 26)},${clampByte(bb - 26)},0.25)`;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(0, 0, size, size);
    }
  } else if (kind === "marble") {
    // Subtle diagonal gallery veining
    ctx.strokeStyle = `rgba(${clampByte(br - 32)},${clampByte(bg - 30)},${clampByte(bb - 26)},0.22)`;
    for (let v = 0; v < 9; v++) {
      ctx.lineWidth = 1 + (v % 3);
      ctx.beginPath();
      let x = (v * 67) % size;
      let y = 0;
      ctx.moveTo(x, y);
      for (let s = 0; s < 12; s++) {
        x += 34 + Math.sin(s * 1.4 + v) * 28;
        y += size / 11;
        ctx.lineTo(x % size, y);
      }
      ctx.stroke();
    }
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  const rep = kind === "lab_tile" || kind === "asphalt" ? 5 : 3;
  map.repeat.set(rep, rep);
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

const propMat = (color: number | string, roughness = 0.72, metalness = 0, clearcoat = 0) =>
  new THREE.MeshPhysicalMaterial({ color, roughness, metalness, clearcoat, clearcoatRoughness: 0.35 });

/** Build tasteful non-pickable contextual 3D props in unit scale (~120 mm model reference). */
function buildPropsForTheme(theme: PropTheme, accentHex?: string): THREE.Group {
  const root = new THREE.Group();
  root.name = `showcase-props-${theme}`;
  const accent = accentHex || "#e27d42";

  if (theme === "desk") {
    // 1. Ceramic coffee mug (far back-right)
    const mug = new THREE.Group();
    const mugMat = propMat(0xf2ede3, 0.28, 0, 0.45);
    const mugBody = new THREE.Mesh(new THREE.CylinderGeometry(36, 31, 66, 28), mugMat);
    mugBody.rotation.x = Math.PI / 2;
    mugBody.position.set(0, 0, 33);
    const mugRim = new THREE.Mesh(new THREE.TorusGeometry(35, 2.6, 10, 28), mugMat);
    mugRim.position.set(0, 0, 65);
    const coffee = new THREE.Mesh(new THREE.CylinderGeometry(32.5, 32.5, 2, 24), propMat(0x3a2417, 0.18, 0, 0.6));
    coffee.rotation.x = Math.PI / 2;
    coffee.position.set(0, 0, 56);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(16, 4.2, 10, 20, Math.PI), mugMat);
    handle.rotation.x = Math.PI / 2;
    handle.rotation.y = -Math.PI / 2;
    handle.position.set(34, 0, 34);
    mug.add(mugBody, mugRim, coffee, handle);
    mug.position.set(175, 130, 0);
    mug.rotation.z = -0.35;
    root.add(mug);

    // 2. Stack of 2 hardcover design books (far back-left)
    const books = new THREE.Group();
    const book1Cover = new THREE.Mesh(new THREE.BoxGeometry(150, 105, 18), propMat(0x8c3b3d, 0.78));
    book1Cover.position.set(0, 0, 9);
    const book1Pages = new THREE.Mesh(new THREE.BoxGeometry(142, 99, 13), propMat(0xf0eadc, 0.92));
    book1Pages.position.set(2, 0, 9);
    const book2Cover = new THREE.Mesh(new THREE.BoxGeometry(134, 94, 15), propMat(0xc79242, 0.74));
    book2Cover.position.set(-4, 4, 25.5);
    book2Cover.rotation.z = 0.08;
    const book2Pages = new THREE.Mesh(new THREE.BoxGeometry(127, 88, 11), propMat(0xf3eee2, 0.92));
    book2Pages.position.set(-2, 4, 25.5);
    book2Pages.rotation.z = 0.08;
    books.add(book1Cover, book1Pages, book2Cover, book2Pages);
    books.position.set(-185, 135, 0);
    books.rotation.z = 0.24;
    root.add(books);

    // 3. Minimal potted succulent (far back center-left)
    const plant = new THREE.Group();
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(31, 24, 52, 24), propMat(accent, 0.82));
    pot.rotation.x = Math.PI / 2;
    pot.position.set(0, 0, 26);
    const soil = new THREE.Mesh(new THREE.CylinderGeometry(28.5, 28.5, 2, 20), propMat(0x4a392c, 0.95));
    soil.rotation.x = Math.PI / 2;
    soil.position.set(0, 0, 49);
    const leafMat = propMat(0x5f7d58, 0.62);
    const leafGeo = new THREE.SphereGeometry(12, 12, 10);
    for (let ring = 0; ring < 2; ring++) {
      const count = ring === 0 ? 7 : 5;
      const r = ring === 0 ? 18 : 9;
      const z = ring === 0 ? 58 : 66;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + ring * 0.4;
        const leaf = new THREE.Mesh(leafGeo, leafMat);
        leaf.scale.set(1.2, 0.65, 0.55);
        leaf.position.set(Math.cos(a) * r, Math.sin(a) * r, z);
        leaf.rotation.z = a;
        leaf.rotation.y = ring === 0 ? -0.35 : -0.65;
        plant.add(leaf);
      }
    }
    plant.add(pot, soil);
    plant.position.set(-55, 215, 0);
    root.add(plant);
  } else if (theme === "track") {
    // Racing curbs curving behind the vehicle + traffic cones + tire stack
    const redMat = propMat(accent, 0.65);
    const whiteMat = propMat(0xf2f4f7, 0.7);
    const curbGeo = new THREE.BoxGeometry(36, 22, 6);
    for (let i = 0; i < 11; i++) {
      const a = Math.PI * 0.16 + (i / 10) * Math.PI * 0.68;
      const seg = new THREE.Mesh(curbGeo, i % 2 === 0 ? redMat : whiteMat);
      seg.position.set(Math.cos(a) * 230, Math.sin(a) * 210, 3);
      seg.rotation.z = a - Math.PI / 2;
      root.add(seg);
    }
    // Two orange/accent racing cones
    const coneMat = propMat(0xf97316, 0.52);
    const baseMat = propMat(0x272a30, 0.78);
    for (const [cx, cy] of [[-170, 125], [185, 115]] as const) {
      const cone = new THREE.Group();
      const b = new THREE.Mesh(new THREE.BoxGeometry(26, 26, 4), baseMat);
      b.position.z = 2;
      const c = new THREE.Mesh(new THREE.ConeGeometry(10, 34, 16), coneMat);
      c.rotation.x = Math.PI / 2;
      c.position.z = 21;
      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 7, 7, 16), whiteMat);
      stripe.rotation.x = Math.PI / 2;
      stripe.position.z = 22;
      cone.add(b, c, stripe);
      cone.position.set(cx, cy, 0);
      root.add(cone);
    }
    // Tire barrier stack far back-left
    const rubber = propMat(0x1f2226, 0.88);
    for (let t = 0; t < 3; t++) {
      const tire = new THREE.Mesh(new THREE.TorusGeometry(22, 9, 10, 22), rubber);
      tire.position.set(-195, 185, 9 + t * 18);
      root.add(tire);
    }
  } else if (theme === "factory") {
    // Safety yellow/accent bollards + industrial pallet & tote crates in background
    const postMat = propMat(accent, 0.45, 0.15);
    const capMat = propMat(0x262930, 0.5, 0.4);
    for (const [px, py] of [[-210, 140], [-75, 215], [75, 215], [210, 140]] as const) {
      const post = new THREE.Group();
      const base = new THREE.Mesh(new THREE.CylinderGeometry(13, 15, 5, 16), capMat);
      base.rotation.x = Math.PI / 2;
      base.position.z = 2.5;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 6.5, 68, 16), postMat);
      pole.rotation.x = Math.PI / 2;
      pole.position.z = 38;
      post.add(base, pole);
      post.position.set(px, py, 0);
      root.add(post);
    }
    // Stacked industrial storage crate on wooden EUR pallet (back-right)
    const pallet = new THREE.Group();
    const wood = propMat(0xb69162, 0.85);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(110, 82, 12), wood);
    deck.position.z = 6;
    const crate1 = new THREE.Mesh(new THREE.BoxGeometry(46, 36, 32), propMat(0x3b638c, 0.58));
    crate1.position.set(-22, -8, 28);
    const crate2 = new THREE.Mesh(new THREE.BoxGeometry(46, 36, 32), propMat(0x475569, 0.58));
    crate2.position.set(26, 6, 28);
    pallet.add(deck, crate1, crate2);
    pallet.position.set(175, 175, 0);
    pallet.rotation.z = -0.28;
    root.add(pallet);
  } else if (theme === "workbench") {
    // Self-healing cutting mat under the model + parts tray + aluminum cylinder weight
    const matBody = new THREE.Mesh(new THREE.BoxGeometry(310, 210, 2.2), propMat(accent, 0.78));
    matBody.position.set(0, 0, 1.1);
    root.add(matBody);
    // Anodized screw tray (back-right)
    const tray = new THREE.Mesh(new THREE.BoxGeometry(68, 46, 9), propMat(0x3a404a, 0.38, 0.72));
    tray.position.set(185, 118, 4.5);
    tray.rotation.z = -0.18;
    const hexCan = new THREE.Mesh(new THREE.CylinderGeometry(18, 18, 46, 20), propMat(0xc8cdd4, 0.32, 0.85));
    hexCan.rotation.x = Math.PI / 2;
    hexCan.position.set(-180, 128, 23);
    root.add(tray, hexCan);
  } else if (theme === "showroom") {
    // Sleek low chamfered circular exhibition plinth ring + subtle accent halo
    const ringOuter = new THREE.Mesh(new THREE.TorusGeometry(148, 3.2, 12, 64), propMat(0x3a404c, 0.35, 0.7));
    ringOuter.position.z = 1.6;
    const accentGlow = new THREE.MeshStandardMaterial({
      color: accent,
      emissive: accent,
      emissiveIntensity: 0.75,
      roughness: 0.25,
      metalness: 0.1,
    });
    const halo = new THREE.Mesh(new THREE.TorusGeometry(142, 1.4, 10, 64), accentGlow);
    halo.position.z = 2.4;
    root.add(ringOuter, halo);
  } else if (theme === "outdoor") {
    // Architectural stone planter blocks with minimalist greenery behind the model
    const stone = propMat(0xd4cfc5, 0.88);
    const shrubMat = propMat(accent, 0.74);
    for (const [bx, by, rot] of [[-185, 165, 0.22], [185, 165, -0.22]] as const) {
      const planter = new THREE.Group();
      const box = new THREE.Mesh(new THREE.BoxGeometry(92, 42, 34), stone);
      box.position.z = 17;
      for (const ox of [-24, 0, 24]) {
        const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(18, 1), shrubMat);
        bush.position.set(ox, 0, 44 + (ox === 0 ? 5 : 0));
        bush.scale.set(1, 0.9, 1.15);
        planter.add(bush);
      }
      planter.add(box);
      planter.position.set(bx, by, 0);
      planter.rotation.z = rot;
      root.add(planter);
    }
  }

  root.traverse((obj) => {
    obj.userData.showcaseStage = true;
    obj.raycast = () => {};
  });
  return root;
}

export class ShowcaseStage {
  readonly group = new THREE.Group();
  private floor: THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial>;
  private alphaMap: THREE.CanvasTexture;
  private groundMap: THREE.CanvasTexture | null = null;
  private propsGroup: THREE.Group | null = null;
  private mode: StageMode = "cad";
  private activeSpec: CustomSceneSpec = STUDIO_SPEC;
  private builtGroundKey = "";
  private builtPropKey = "";

  constructor() {
    this.group.name = "showcase-stage";
    this.group.visible = false;

    this.alphaMap = makeRadialAlphaTexture(0.68);
    const geo = new THREE.CircleGeometry(1, 64);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xf4f0e8,
      roughness: 0.9,
      metalness: 0,
      alphaMap: this.alphaMap,
      transparent: true,
      depthWrite: false,
    });
    this.floor = new THREE.Mesh(geo, mat);
    this.floor.renderOrder = -3;
    this.floor.userData.noAO = true;
    this.floor.raycast = () => {};
    this.group.add(this.floor);
  }

  setMode(mode: StageMode, custom?: CustomSceneSpec | null) {
    this.mode = mode;
    this.group.visible = mode !== "cad";
    if (mode === "cad") return;

    const spec = specForStage(mode, custom);
    this.activeSpec = spec;

    // 1. Update floor material & procedural texture only when ground spec changes
    const gKey = `${spec.groundKind}|${spec.groundColor}|${spec.accentColor ?? ""}|${spec.groundRoughness ?? ""}`;
    if (gKey !== this.builtGroundKey) {
      this.builtGroundKey = gKey;
      this.groundMap?.dispose();
      this.groundMap = makeGroundAlbedoTexture(spec.groundKind, spec.groundColor, spec.accentColor);
      const mat = this.floor.material;
      mat.map = this.groundMap;
      mat.color.set(this.groundMap ? "#ffffff" : spec.groundColor);
      mat.roughness = spec.groundRoughness ?? (spec.groundKind === "seamless" ? 0.9 : 0.68);
      mat.metalness = spec.groundKind === "slate" ? 0.08 : 0.02;
      mat.depthWrite = spec.groundKind !== "seamless";
      mat.needsUpdate = true;
    }

    // 2. Rebuild procedural 3D props only when prop theme or accent color changes
    const pKey = `${spec.props}|${spec.accentColor ?? ""}`;
    if (pKey !== this.builtPropKey) {
      this.builtPropKey = pKey;
      if (this.propsGroup) {
        this.group.remove(this.propsGroup);
        this.disposeObject(this.propsGroup);
        this.propsGroup = null;
      }
      if (spec.props !== "none") {
        this.propsGroup = buildPropsForTheme(spec.props, spec.accentColor);
        this.group.add(this.propsGroup);
      }
    }
  }

  /** Position the floor and contextual props cleanly underneath and behind the current model bounds. */
  place(bounds: THREE.Box3 | null) {
    if (this.mode === "cad") return;
    if (!bounds || bounds.isEmpty()) {
      this.group.position.set(0, 0, -0.04);
      this.floor.scale.setScalar(380);
      if (this.propsGroup) this.propsGroup.scale.setScalar(1);
      return;
    }
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const maxHoriz = Math.max(size.x, size.y, 40);
    const maxDim = Math.max(size.x, size.y, size.z, 40);
    // Keep surface slightly below ContactShadow (-0.01) so contact shadows render crisply on top.
    this.group.position.set(center.x, center.y, bounds.min.z - 0.06);

    const floorRadius = Math.max(maxHoriz * 5.0, 360);
    this.floor.scale.setScalar(floorRadius);

    if (this.propsGroup) {
      // Showroom plinth hugs the horizontal footprint; background props scale harmoniously with overall size.
      const propScale =
        this.activeSpec.props === "showroom"
          ? Math.max(0.45, Math.min(4.5, (maxHoriz * 0.78) / 138))
          : Math.max(0.45, Math.min(4.0, maxDim / 120));
      this.propsGroup.scale.setScalar(propScale);
    }
  }

  private disposeObject(root: THREE.Object3D) {
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
      else m.material?.dispose();
    });
  }

  dispose() {
    this.alphaMap.dispose();
    this.groundMap?.dispose();
    this.disposeObject(this.group);
  }
}
