import { describe, expect, it } from "vitest";
import { deliveryState, EVENTS, eventLabel, urlProblem } from "./webhookModel";

describe("webhook page words", () => {
  it("checks the address before asking the server", () => {
    expect(urlProblem("")).toMatch(/Enter the address/);
    expect(urlProblem("ci.example.com/hook")).toMatch(/https:\/\//);
    expect(urlProblem("ftp://example.com/x")).toMatch(/must start/);
    expect(urlProblem("https://user:pw@example.com/x")).toMatch(/user name/);
    expect(urlProblem("https://ci.example.com/hooks/thrivima?token=abc")).toBeNull();
  });

  it("names every event the server sends", () => {
    expect(EVENTS.map((e) => e.id).sort()).toEqual(["comment.created", "document.version_created", "release.state_changed", "review.state_changed"]);
    expect(eventLabel("ping")).toBe("Test event");
    expect(eventLabel("comment.created")).toBe("Comment posted");
  });

  it("says how a delivery went", () => {
    expect(deliveryState({ status: "succeeded", attempts: 1, response_status: 204, error: null })).toEqual({ label: "Delivered", tone: "success", detail: "HTTP 204" });
    expect(deliveryState({ status: "pending", attempts: 0, response_status: null, error: null }).label).toBe("Sending");
    expect(deliveryState({ status: "pending", attempts: 2, response_status: 503, error: "HTTP 503" })).toMatchObject({ label: "Retrying", tone: "warning", detail: "HTTP 503" });
    expect(deliveryState({ status: "failed", attempts: 8, response_status: null, error: "timed out" })).toMatchObject({ label: "Failed", detail: "timed out" });
  });
});
