/**
 * The shared UI layer in one import (plan section 2.5): components, icon types
 * and the Icon convention, format helpers (C8), commands and shortcuts (C4) and
 * the dock (C5). `import { Button, toast, useCommands } from "../ui"`.
 *
 * Every module re-exported here is free of side effects apart from its own
 * stylesheet, so the JS of an unused component tree-shakes. CAD glyph sets stay
 * in their folders (`ui/icons/cad/core`, plan section 2.4); import them from there.
 */

// ---------------------------------------------------------------- components: actions and overlays
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from "./components/Button";
export { IconButton, type IconButtonProps } from "./components/IconButton";
export { type DisabledProps, disabledOf } from "./components/inactive";
export { Tooltip, type TooltipProps } from "./components/Tooltip";
export { Kbd, type KbdProps, ariaKeyshortcuts, formatShortcut, shortcutKeys, spokenShortcut } from "./components/Kbd";
export {
  Menu,
  type MenuProps,
  type MenuItem,
  type MenuItemsSource,
  type MenuActionItem,
  type MenuCheckboxItem,
  type MenuRadioItem,
  type MenuSubmenuItem,
  type MenuSeparatorItem,
  type MenuLabelItem,
  type MenuHeaderItem,
} from "./components/Menu";
export {
  ContextMenu,
  type ContextMenuProps,
  openContextMenuAt,
  openContextMenuFor,
  type OpenContextMenuOptions,
  isContextMenuKey,
  isKeyboardContextMenu,
  longPress,
  menuPointFor,
  type LongPressOptions,
} from "./components/ContextMenu";
export {
  commandItem,
  commandItems,
  type CommandItemOptions,
  contextMenuItems,
  type ContextMenuSpec,
  copyText,
  MAX_SUGGESTED,
  standardItems,
  type StandardItemsOptions,
  suggestionItems,
} from "./components/contextItems";
export { SuggestedGroup, type SuggestedGroupProps, NextStepChip, type NextStepChipProps, useNextStep } from "./components/Suggestions";
export {
  AnchoredIsland,
  type AnchoredIslandProps,
  type AnchoredIslandHandle,
  type IslandPlacement,
  type IslandPoint,
  type IslandRect,
} from "./components/AnchoredIsland";
export { placeIsland, positionIsland, type IslandPosition, type PositionIslandOptions } from "./components/islandPlacement";
export { Dialog, type DialogProps } from "./components/Dialog";
export { ActionSheet, type ActionSheetProps, SheetGroup, SheetRow, type SheetRowProps } from "./components/ActionSheet";
export { ConfirmDialog, type ConfirmDialogProps, confirmDialog, confirmChoice, type ConfirmChoice, type ConfirmOptions } from "./components/ConfirmDialog";
export { Popover, type PopoverProps, type PopoverOutsideEvent } from "./components/Popover";
export { toast, dismissToast, lastToast, type ToastOptions, type ToastAction, type ToastRecord, type ToastTone } from "./components/Toast";

// ---------------------------------------------------------------- components: forms
export { Field, type FieldProps, useFieldControl, type FieldControl, type FieldControlOptions } from "./components/Field";
export { Input, type InputProps, type ControlSize } from "./components/Input";
export { Textarea, type TextareaProps } from "./components/Textarea";
export { NumberInput, type NumberInputProps } from "./components/NumberInput";
export { Select, type SelectProps, type SelectOption } from "./components/Select";
export { Segmented, type SegmentedProps, type SegmentedOption } from "./components/Segmented";
export { Toggle, type ToggleProps } from "./components/Toggle";
export { Checkbox, type CheckboxProps } from "./components/Checkbox";
export { RadioCards, type RadioCardsProps, type RadioCardOption } from "./components/RadioCards";
export { Slider, type SliderProps } from "./components/Slider";
export { InlineEdit, type InlineEditProps } from "./components/InlineEdit";

// ---------------------------------------------------------------- components: display
export { Badge, type BadgeProps, type BadgeTone } from "./components/Badge";
export { StatusDot, StatusMark, type StatusDotProps, type StatusTone as StatusDotTone } from "./components/StatusDot";
export { Avatar, type AvatarProps, type AvatarSize, AvatarStack, type AvatarStackProps, type AvatarPerson } from "./components/Avatar";
export { EmptyState, type EmptyStateProps, type EmptyStateAction } from "./components/EmptyState";
export { ErrorBoundary, type ErrorBoundaryProps } from "./components/ErrorBoundary";
export { Spinner, type SpinnerProps } from "./components/Spinner";
export { ProgressBar, type ProgressBarProps } from "./components/ProgressBar";
export { Skeleton, type SkeletonProps, SkeletonText, type SkeletonTextProps } from "./components/Skeleton";
export {
  Tabs,
  type TabsProps,
  TabsList,
  type TabsListProps,
  TabsTrigger,
  type TabsTriggerProps,
  TabsContent,
  type TabsContentProps,
} from "./components/Tabs";
export { Card, type CardProps } from "./components/Card";
export { Table, type TableProps } from "./components/Table";

// ---------------------------------------------------------------- components: layout
export {
  Toolbar,
  type ToolbarProps,
  type ToolbarGroup,
  type ToolbarItem,
  ToolbarButton,
  type ToolbarButtonProps,
  ToolbarSplitButton,
  ToolbarMenuButton,
  ToolbarSeparator,
} from "./components/Toolbar";
export type { ToolbarPriority } from "./components/toolbarLayout";
export { Panel, type PanelProps, PanelHeader, type PanelHeaderProps, Collapsible, type CollapsibleProps } from "./components/Panel";
export { FloatingPanel, type FloatingPanelProps } from "./components/FloatingPanel";
export { RefField, refListJustClosed, type RefFieldProps, type RefOption } from "./components/RefField";
export {
  StatusBar,
  type StatusBarProps,
  StatusItem,
  type StatusItemProps,
  type StatusTone as StatusItemTone,
  StatusDivider,
} from "./components/StatusBar";
export { StudioLayout, type StudioLayoutProps } from "./components/StudioLayout";

// ---------------------------------------------------------------- icons
export type { IconComponent, IconProps } from "./icons/types";
export { Icon, type UiIconProps, type IconSize, ICON_DEFAULTS, ICON_SIZES, ICON_STROKE_WIDTH } from "./icons/Icon";
export { createCadIcon, type CadIcon, type CadPart, type CadTone } from "./icons/createCadIcon";

// ---------------------------------------------------------------- format helpers (C8)
export * from "./format";

// ---------------------------------------------------------------- commands and shortcuts (C4)
// formatShortcut and ariaKeyshortcuts come from Kbd above; they wrap the same parser.
export type {
  Command,
  CommandContext,
  CommandGroup,
  CommandParams,
  ObjectParamSchema,
  ParamSchema,
  Scope,
  SelectionItem,
  Suggestion,
} from "./commands";
export { CommandRegistry, registry, runCommand, SCOPE_RANK, type ScopedCommand, useCommandEnabled, useCommandList, useCommands, useSuggestions } from "./commands";
// Suggestions (UX-C) and the agent-readable catalog (UX-D).
export { applies, getSuggestions, rankSuggestions, runSuggestion, suggestionOf, type RankedSuggestion } from "./commands";
export { describeCommand, iconName, listCommands, normalizeParams, type CommandInfo, type ListCommandsOptions } from "./commands";
export { handleKeyDown, installKeyboardDispatcher, isEditableTarget } from "./commands";
export { detectPlatform, matchesShortcut, parseShortcut, type Platform } from "./commands";
export { effectiveShortcut, useKeymap } from "./commands";

// ---------------------------------------------------------------- dock (C5)
export * from "./dock";

// ---------------------------------------------------------------- app-level pieces
export { UiProvider } from "./UiProvider";
export { Logo } from "./Logo";
export { usePersistentState, readPersisted, writePersisted } from "./lib/persist";
export { isSimpleView, phoneView, setPhoneView, useSimpleView } from "./layout/simpleView";
export { COMPACT_QUERY, PHONE_LANDSCAPE_QUERY, PHONE_QUERY, TABLET_QUERY, useCompact, useMediaQuery, usePhone, useTablet } from "./lib/media";
export { decodeSegment } from "./lib/uri";
