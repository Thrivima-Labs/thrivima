/**
 * Unicode characters that must not be used as icons (plan section 2.4: one icon
 * family, no emoji or glyph icons), for the tools/check-ui.mjs guardrail and
 * its messages. Each maps to the Lucide icon (lucide-react export name) or core
 * CAD glyph (ui/icons/cad/core) that replaces it.
 *
 * Not listed, because they are text rather than icons: keyboard symbols that
 * label keys (⌘ ⇧ ⌥ ⌃ ↩ ⌫), drafting and GD&T notation (⌀ ⌒ ⌖ ⏤ ○ ◎ ⊥ ∥ in a
 * drawing callout), and arrows or × between words ("A → B", "10 × 20").
 * Erasable TypeScript only, so Node scripts can import this file directly.
 */
export const GLYPH_REPLACEMENTS: Readonly<Record<string, string>> = {
  // The plan's list (section 2.4).
  "●": "StatusDot (ui/components), or Eye for visibility",
  "○": "Circle, or EyeOff for visibility",
  "☆": "Star",
  "★": "Star with a fill",
  "☾": "Moon",
  "☀": "Sun",
  "⋯": "Ellipsis",
  "⎇": "GitBranch",
  "🔒": "Lock",
  "🔔": "Bell",
  "⚓": "Anchor, or Lock for a fixed instance",
  // Also in today's UI or common substitutes for icons.
  "⋮": "EllipsisVertical",
  "✓": "Check",
  "✔": "Check",
  "✗": "X",
  "✕": "X",
  "✖": "X",
  "×": "X (as a close or remove button)",
  "•": "StatusDot (ui/components)",
  "▾": "ChevronDown",
  "▼": "ChevronDown",
  "▴": "ChevronUp",
  "▲": "ChevronUp",
  "▸": "ChevronRight",
  "▶": "ChevronRight, or Play",
  "◂": "ChevronLeft",
  "◀": "ChevronLeft",
  "⚙": "Settings",
  "↺": "Undo2, or RotateCcw",
  "↻": "Redo2, or RotateCw",
  "⟳": "RefreshCw",
  "⚠": "TriangleAlert",
  "ℹ": "Info",
  "✎": "Pencil",
  "✏": "Pencil",
  "✂": "Scissors",
  "⧉": "Copy",
  "⊕": "Plus, or CirclePlus",
  "⊖": "Minus, or CircleMinus",
  "⌂": "House",
  "⭐": "Star",
  "📌": "Pin",
  "📎": "Paperclip",
  "📁": "Folder",
  "📄": "File",
  "🔍": "Search",
  "🗑": "Trash2",
  "👁": "Eye",
  "💬": "MessageSquare",
  "📐": "Ruler, or a core CAD glyph",
  "🧊": "Part (core CAD glyph)",
};

/** The characters alone, in the order above. */
export const FORBIDDEN_GLYPHS: readonly string[] = Object.keys(GLYPH_REPLACEMENTS);
