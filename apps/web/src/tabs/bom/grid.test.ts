import { describe, expect, it } from "vitest";
import { afterCommit, gridKey, isPrintable, stepAlong } from "./grid";

const size = { rows: 4, cols: 3 }; // a header row and three lines

describe("gridKey", () => {
  it("moves with the arrows and stops at the edges", () => {
    expect(gridKey({ key: "ArrowDown" }, [1, 1], size)).toEqual({ type: "move", to: [2, 1] });
    expect(gridKey({ key: "ArrowUp" }, [0, 1], size)).toEqual({ type: "move", to: [0, 1] });
    expect(gridKey({ key: "ArrowRight" }, [1, 2], size)).toEqual({ type: "move", to: [1, 2] });
    expect(gridKey({ key: "ArrowLeft" }, [1, 0], size)).toEqual({ type: "move", to: [1, 0] });
  });
  it("jumps with Home, End, Ctrl and the page keys", () => {
    expect(gridKey({ key: "Home" }, [2, 2], size)).toEqual({ type: "move", to: [2, 0] });
    expect(gridKey({ key: "End" }, [2, 0], size)).toEqual({ type: "move", to: [2, 2] });
    expect(gridKey({ key: "Home", ctrlKey: true }, [2, 2], size)).toEqual({ type: "move", to: [0, 0] });
    expect(gridKey({ key: "End", metaKey: true }, [1, 0], size)).toEqual({ type: "move", to: [3, 2] });
    expect(gridKey({ key: "ArrowDown", ctrlKey: true }, [1, 1], size)).toEqual({ type: "move", to: [3, 1] });
    expect(gridKey({ key: "PageDown" }, [1, 1], size)).toEqual({ type: "move", to: [3, 1] });
    expect(gridKey({ key: "PageUp" }, [3, 1], size)).toEqual({ type: "move", to: [0, 1] });
  });
  it("tabs along the row, wraps, and lets focus leave at either end", () => {
    expect(gridKey({ key: "Tab" }, [1, 2], size)).toEqual({ type: "move", to: [2, 0] });
    expect(gridKey({ key: "Tab", shiftKey: true }, [2, 0], size)).toEqual({ type: "move", to: [1, 2] });
    expect(gridKey({ key: "Tab" }, [3, 2], size)).toBeNull();
    expect(gridKey({ key: "Tab", shiftKey: true }, [0, 0], size)).toBeNull();
  });
  it("edits on Enter, F2 or a typed character, activates on Space, clears on Delete", () => {
    expect(gridKey({ key: "Enter" }, [1, 1], size)).toEqual({ type: "edit" });
    expect(gridKey({ key: "F2" }, [1, 1], size)).toEqual({ type: "edit" });
    expect(gridKey({ key: "7" }, [1, 1], size)).toEqual({ type: "edit", initial: "7" });
    expect(gridKey({ key: " " }, [1, 1], size)).toEqual({ type: "activate" });
    expect(gridKey({ key: "Delete" }, [1, 1], size)).toEqual({ type: "clear" });
    expect(gridKey({ key: "Backspace" }, [1, 1], size)).toEqual({ type: "clear" });
  });
  it("leaves shortcuts and Alt alone", () => {
    expect(gridKey({ key: "z", ctrlKey: true }, [1, 1], size)).toBeNull();
    expect(gridKey({ key: "ArrowDown", altKey: true }, [1, 1], size)).toBeNull();
    expect(gridKey({ key: "Escape" }, [1, 1], size)).toBeNull();
    expect(isPrintable({ key: "Shift" })).toBe(false);
  });
});

describe("after an edit", () => {
  it("Enter goes down, Shift+Enter up, never into the header", () => {
    expect(afterCommit([1, 1], "down", size)).toEqual([2, 1]);
    expect(afterCommit([3, 1], "down", size)).toEqual([3, 1]);
    expect(afterCommit([1, 1], "up", size)).toEqual([1, 1]);
  });
  it("Tab goes to the next cell, wrapping; it stays put at the ends", () => {
    expect(afterCommit([1, 2], "next", size)).toEqual([2, 0]);
    expect(afterCommit([3, 2], "next", size)).toEqual([3, 2]);
    expect(afterCommit([2, 0], "previous", size)).toEqual([1, 2]);
    expect(afterCommit([1, 0], "previous", size)).toEqual([1, 0]);
  });
  it("stepAlong returns null past the ends", () => {
    expect(stepAlong([0, 0], -1, size)).toBeNull();
    expect(stepAlong([3, 2], 1, size)).toBeNull();
  });
});
