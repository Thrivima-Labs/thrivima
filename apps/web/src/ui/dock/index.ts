/** Contract C5 (plan section 4.2): dock panels, the rail, the host and resizable side docks. */
export type { DockApi, DockPanelDef } from "./types";
export { DockProvider, useDock, useDockPanel, useDockStore } from "./DockProvider";
export { DockRail, type DockRailProps } from "./DockRail";
export { DockHost, type DockHostProps } from "./DockHost";
export { ResizableDock, type ResizableDockHandle, type ResizableDockProps } from "./ResizableDock";
export { DOCK_SIZES, PUSH_BREAKPOINT, RAIL_WIDTH } from "./resize";
export { DockStore } from "./store";
export { DockStack, DockTopContext, StudioNavContext } from "./DockTop";
