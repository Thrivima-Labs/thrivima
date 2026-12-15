/** Contract C4 (plan section 4.2): commands, scopes and the single keyboard dispatcher. */
export type {
  Command,
  CommandContext,
  CommandGroup,
  CommandParams,
  IconComponent,
  ObjectParamSchema,
  ParamSchema,
  Scope,
  SelectionItem,
  Suggestion,
} from "./types";
export { CommandRegistry, registry, runCommand, SCOPE_RANK, type ScopedCommand } from "./registry";
export { applies, getSuggestions, rankSuggestions, runSuggestion, suggestionOf, type RankedSuggestion } from "./suggest";
export { describeCommand, iconName, listCommands, normalizeParams, type CommandInfo, type ListCommandsOptions } from "./catalog";
export { handleKeyDown, installKeyboardDispatcher, isEditableTarget } from "./dispatcher";
export { ariaKeyShortcuts, detectPlatform, formatShortcut, matchesShortcut, parseShortcut, type Platform } from "./keys";
export { useCommandEnabled, useCommandList, useCommands, useKeymap, useSuggestions } from "./react";
export { bindingsOf, effectiveShortcut, getKeymap, overrideOf, resetKeymap, setBindings, setKeymap, subscribeKeymap, withKeymap, type Keymap } from "./keymap";
export {
  chordIds,
  clashesFor,
  findCollisions,
  overlapKind,
  reservedReason,
  sameChord,
  shortcutFromEvent,
  withoutChord,
  type BindingOwner,
  type BindingScope,
  type Clash,
  type Collision,
  type OverlapKind,
} from "./conflicts";
