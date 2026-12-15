/**
 * What the Assembly tab hands its Teleop runtime (TeleopRuntime.tsx, loaded
 * on demand). Types only, so the tab does not pull the runtime in.
 */
import type { MutableRefObject } from "react";
import type { DocSession } from "../../../doc/session";
import type { Op } from "../../../doc/types";
import type { RegenResult } from "../../../partstudio/regen";
import type { OverlayContext, ViewBody } from "../../../viewport/Viewport";
import type { JointView, Pose } from "../JointsPanel";

export interface TeleopHost {
  session: DocSession;
  tabId: string;
  theme: "dark" | "light";
  editReason: string | null;
  /** This tab's joints with their live values (the slider's draft while one moves). */
  joints: JointView[];
  poses: Pose[];
  /** Parts already rebuilt for this tab, by part source key; the runtime loads the follower's others. */
  parts: Record<string, RegenResult>;
  regenFor: (tab: string, configuration?: string | null) => Promise<RegenResult>;
  /** The follower drawn beside the leader in this tab's view (never picked); null removes it. */
  setFollowerView: (bodies: ViewBody[] | null) => void;
  /** Ops that move the follower to where the leader's committed values put it, added to the leader's commit (one undo). */
  commitHook: MutableRefObject<((leader: Record<string, number>) => Op[]) | null>;
  /** Shared by the runtime's live part and its dock panel. */
  bus: MutableRefObject<Record<string, unknown>>;
  overlay: OverlayContext | null;
  canvas: HTMLElement | null;
  openPanel: () => void;
  /** Drives one of this tab's joints and commits, as the Joints panel's field does. */
  driveJoint: (mate: string, value: number) => void;
  undoToast: (title: string, undo: () => void, description?: string) => void;
}
