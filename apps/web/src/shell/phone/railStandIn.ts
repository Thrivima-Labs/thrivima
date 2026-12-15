/**
 * Lessons point at and press the dock rail's buttons (`[data-dock-button]`,
 * named by the panel's label; learn/lessons). A phone has no rail
 * (ui/dock/DockRail.tsx): the Tools sheet lists the panels, each cell with the
 * rail's hook, and the chat bar is the Assistant. So while Tools is closed a
 * lesson points at its button, and a demo opens the panel itself.
 */

/** A lesson's target, as learn/coach.ts has it. */
export interface RailTargetLike {
  selector: string;
  name?: string | RegExp;
  side?: "top" | "bottom" | "left" | "right";
}

export const isRailTarget = (t: RailTargetLike): boolean => t.selector.includes("[data-dock-button]");

/** The registered panel a rail target names, or null. `matches` is the lessons' name rule (coach.ts nameMatches). */
export function railPanel<P extends { id: string; label: string }>(t: RailTargetLike, panels: readonly P[], matches: (label: string, name: RailTargetLike["name"]) => boolean): P | null {
  return isRailTarget(t) ? (panels.find((p) => matches(p.label, t.name)) ?? null) : null;
}

/** What a coach mark points at instead of the rail button for `panelId`: the bar's Show chat for the Assistant, else Tools. */
export function railStandIn(panelId: string): RailTargetLike {
  return panelId === "assistant"
    ? { selector: ".phone-chat button[data-phone-chat-toggle]", name: "Show chat", side: "top" }
    : { selector: ".phone-chat button.phone-chat-tools", name: "Tools", side: "top" };
}
