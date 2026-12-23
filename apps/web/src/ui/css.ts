/**
 * The style sheets of the controls every page has, in the order they apply in. They come before the global sheets
 * (main.tsx), which restyle them with rules of equal weight: .sh-card-media over .ui-card-media, say. A control still
 * imports its own sheet; named here first, it has its place here whatever the bundler puts into which file, and in
 * development too. A new sheet goes to the end.
 */
import "./icons/createCadIcon.css";
import "./components/Kbd.css";
import "./components/Tooltip.css";
import "./components/Button.css";
import "./components/IconButton.css";
import "./components/Field.css";
import "./components/Input.css";
import "./components/NumberInput.css";
import "./components/Select.css";
import "./components/Segmented.css";
import "./components/FloatingPanel.css";
import "./components/Menu.css";
import "./components/ContextMenu.css";
import "./components/Toast.css";
import "./components/Suggestions.css";
import "./components/AnchoredIsland.css";
import "./components/Dialog.css";
import "./components/ConfirmDialog.css";
import "./components/Toggle.css";
import "./components/Checkbox.css";
import "./components/StatusDot.css";
import "./components/Toolbar.css";
import "./components/RefField.css";
import "./components/StatusBar.css";
import "./components/Textarea.css";
import "./components/Popover.css";
import "./components/RadioCards.css";
import "./components/Slider.css";
import "./components/InlineEdit.css";
import "./components/Badge.css";
import "./components/Avatar.css";
import "./components/EmptyState.css";
import "./components/ErrorBoundary.css";
import "./components/Spinner.css";
import "./components/ProgressBar.css";
import "./components/Skeleton.css";
import "./components/Tabs.css";
import "./components/card.css";
import "./components/table.css";
import "./components/Panel.css";
import "./components/BottomSheet.css";
import "./dock/ResizableDock.css";
import "./layout/layout.css";
import "./components/StudioLayout.css";
import "./icons/Icon.css";
import "./dock/DockRail.css";
import "./dock/DockHost.css";
