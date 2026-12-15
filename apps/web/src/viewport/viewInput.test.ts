/**
 * Which keys steer the 3D view (QA THR-013): the canvas's own, and those from
 * plain controls in a dialog over the view, never those a control uses itself.
 */
import { describe, expect, it } from "vitest";
import { steersView, type KeyTargetLike } from "./viewInput";

/** A node that matches the selectors named in `is` ("input", "[role=radio]", "[data-view-keys]"). */
class Node implements KeyTargetLike {
  constructor(readonly parent: Node | null, readonly is: string[] = []) {}
  closest(selector: string): Node | null {
    const want = selector.split(",").map((s) => s.trim());
    for (let n: Node | null = this; n; n = n.parent) if (n.is.some((t) => want.includes(t))) return n;
    return null;
  }
  contains(other: KeyTargetLike): boolean {
    for (let n: Node | null = other as Node; n; n = n.parent) if (n === this) return true;
    return false;
  }
}

describe("keys that steer the view", () => {
  const page = new Node(null);
  const box = new Node(page, ["[data-view-keys]"]);
  const canvas = new Node(box);
  const dialog = new Node(box);
  const refField = new Node(dialog);
  const done = new Node(dialog);
  const number = new Node(dialog, ["input"]);
  const segmented = new Node(new Node(dialog, ["[role=radiogroup]"]), ["[role=radio]"]);
  const listItem = new Node(page, ["[role=menuitem]"]);
  const tree = new Node(page);

  it("from the canvas itself and from plain controls in a dialog over it", () => {
    expect(steersView(canvas, canvas)).toBe(true);
    expect(steersView(refField, canvas)).toBe(true);
    expect(steersView(done, canvas)).toBe(true);
  });

  it("not from controls that use arrows, nor from outside the view's box", () => {
    expect(steersView(number, canvas)).toBe(false);
    expect(steersView(segmented, canvas)).toBe(false);
    expect(steersView(listItem, canvas)).toBe(false);
    expect(steersView(tree, canvas)).toBe(false);
    expect(steersView(null, canvas)).toBe(false);
  });

  it("a view without a [data-view-keys] box keeps keys to its canvas", () => {
    const bare = new Node(page);
    const beside = new Node(page);
    expect(steersView(bare, bare)).toBe(true);
    expect(steersView(beside, bare)).toBe(false);
  });
});
