import { describe, expect, it } from "vitest";
import { legacyValue } from "./catalog";

describe("legacyValue", () => {
  it("shows a hole saved with modeled_thread: true as modeled until the field is set", () => {
    expect(legacyValue("hole", "thread_representation", { modeled_thread: { t: "bool", v: true } })).toEqual({ t: "choice", v: "modeled" });
    expect(legacyValue("hole", "thread_representation", { modeled_thread: { t: "bool", v: false } })).toBeUndefined();
    expect(legacyValue("hole", "thread_representation", {})).toBeUndefined();
    expect(legacyValue("thread", "thread_representation", { modeled_thread: { t: "bool", v: true } })).toBeUndefined();
  });
});
