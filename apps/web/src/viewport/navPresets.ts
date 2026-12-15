/** Camera navigation presets: the mouse mappings engineers already know (plan §2.6). Behaviour is in navigation.ts. */
export type NavPreset = "graphicad" | "onshape" | "solidworks" | "fusion" | "creo" | "inventor" | "trackpad";

export const NAV_PRESETS: { id: NavPreset; label: string; hint: string }[] = [
  { id: "graphicad", label: "Thrivima", hint: "Right-drag orbit · middle-drag pan · wheel zoom" },
  { id: "onshape", label: "Onshape", hint: "Right-drag orbit · middle or Ctrl+right pan" },
  { id: "solidworks", label: "SolidWorks", hint: "Middle-drag orbit · Ctrl+middle pan" },
  { id: "fusion", label: "Fusion", hint: "Shift+middle orbit · middle pan" },
  { id: "creo", label: "Creo", hint: "Middle-drag orbit · Shift+middle pan" },
  { id: "inventor", label: "Inventor", hint: "Shift+middle orbit · middle pan" },
  { id: "trackpad", label: "Trackpad", hint: "Two-finger scroll pan · pinch zoom · Shift+scroll orbit" },
];
