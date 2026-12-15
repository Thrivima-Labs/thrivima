import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import { errorInfo, friendlyError, isAbortError } from "./errors";

/** What `api()` throws for a gc-server error body. */
function server(status: number, code: string, message: string, details?: unknown) {
  return new ApiError(status, message, { error: { code, message, ...(details ? { details } : {}) } });
}

const GENERIC = "Something went wrong. Try again, and if it keeps happening, reload the page.";
const UNREACHABLE = "Can't reach the Thrivima server. Check your connection, then try again.";

afterEach(() => vi.unstubAllGlobals());

describe("friendlyError: sign-in", () => {
  it("explains wrong credentials and an expired session", () => {
    expect(friendlyError(server(401, "invalid_credentials", "invalid email or password"))).toBe(
      "That email and password don't match. Check them and try again, or reset your password.",
    );
    expect(friendlyError(server(401, "unauthorized", "authentication required"))).toBe("You're signed out. Sign in again to continue.");
  });

  it("says whether the account or the password is wrong", () => {
    expect(friendlyError(server(404, "no_account", "no account uses this email"))).toBe(
      "No Thrivima account uses this email. Check the spelling, or create an account.",
    );
    expect(friendlyError(server(401, "wrong_password", "wrong password"))).toBe(
      "That password is wrong. Try again, or reset it with “Forgot password?”.",
    );
  });

  it("points SSO domains at the SSO button without the raw URL", () => {
    const msg = friendlyError(server(403, "forbidden", "single sign-on is required for acme.com accounts: sign in with /api/auth/sso/start?email=a@acme.com"));
    expect(msg).toBe("Accounts at acme.com sign in through your organization. Use “Sign in with SSO”.");
  });

  it("maps reset and rate-limit answers", () => {
    expect(friendlyError(server(400, "bad_request", "invalid or expired reset token"))).toMatch(/^This password reset link has expired/);
    expect(friendlyError(server(429, "rate_limited", "too many attempts; try again in 42 s"))).toBe("Too many attempts. Wait 42 seconds, then try again.");
    expect(friendlyError(server(429, "rate_limited", "too many attempts; try again in 61 s"))).toBe("Too many attempts. Wait 2 minutes, then try again.");
    expect(errorInfo(server(429, "rate_limited", "too many attempts; try again in 42 s")).retryAfterSeconds).toBe(42);
  });
});

describe("friendlyError: permissions", () => {
  it("names the access that is missing and who grants it", () => {
    expect(friendlyError(server(403, "forbidden", "editor role required to merge"))).toBe("You need edit access to merge. Ask the document's owner for access.");
    expect(friendlyError(server(403, "forbidden", "commenter role required"))).toBe("You need comment access to do this. Ask the document's owner for access.");
    expect(friendlyError(server(403, "forbidden", "document owner role required to share"))).toBe("Only the document's owners can share. Ask the document's owner for help.");
    expect(friendlyError(server(403, "forbidden", "organization admin role required"))).toBe(
      "You need admin rights in this organization to do this. Ask an organization admin for access.",
    );
    expect(friendlyError(server(403, "forbidden", "you do not have export permission on this document"))).toBe(
      "You don't have permission to export this document. Ask its owner to allow exports.",
    );
  });

  it("explains protected branches with the branch name", () => {
    expect(friendlyError(server(403, "forbidden", "branch `main` is protected: merge through an approved design review"))).toBe(
      "“main” is protected. Merge into it through an approved design review.",
    );
  });

  it("falls back to a generic permission sentence", () => {
    expect(friendlyError(server(403, "forbidden", "some new rule nobody mapped"))).toBe("You don't have permission to do that. Ask an owner or admin for access.");
  });
});

describe("friendlyError: missing things", () => {
  it("never shows ids", () => {
    expect(friendlyError(server(404, "not_found", "document not found"))).toBe(
      "This document doesn't exist, or you don't have access to it. Check the link, or ask its owner to share it.",
    );
    expect(friendlyError(server(404, "not_found", "share link not found"))).toBe(
      "This share link no longer exists, or you don't have access to it. Reload to see the latest.",
    );
    expect(friendlyError(server(404, "not_found", "tab `ps1k2j3h4g5f6` not found"))).toBe(
      "That tab no longer exists; someone may have deleted it. Reload to see the latest.",
    );
    expect(friendlyError(server(404, "not_found", "seq 12 (branch head is 9) not found"))).toMatch(/^That point in the history doesn't exist/);
    expect(friendlyError(server(404, "not_found", "endpoint not found"))).toMatch(/^This server doesn't support that action/);
  });
});

describe("friendlyError: conflicts", () => {
  it("asks to retry when someone edited at the same moment", () => {
    expect(friendlyError(server(409, "conflict", "branch head moved; retry"))).toBe("Someone else changed this branch at the same moment. Try again.");
    expect(friendlyError(server(409, "conflict", "a branch with this name already exists"))).toBe("A branch with this name already exists. Choose another name.");
  });

  it("replaces (s) with real plurals", () => {
    const one = server(409, "conflict", "merge has 1 unresolved conflict(s)", { conflicts: [], unresolved: ["x"] });
    expect(friendlyError(one)).toBe("This merge has 1 unresolved conflict. Choose a value for each, then merge again.");
    expect(errorInfo(one).details).toEqual({ conflicts: [], unresolved: ["x"] });
    expect(friendlyError(server(409, "conflict", "merge has 3 unresolved conflict(s)"))).toMatch(/^This merge has 3 unresolved conflicts\./);
    expect(friendlyError(server(409, "conflict", "the branch has 2 open design review(s); close or merge them first"))).toBe(
      "This branch has 2 open design reviews. Close or merge them first.",
    );
  });

  it("has a default for unmapped conflicts", () => {
    expect(friendlyError(server(409, "conflict", "something else"))).toBe("Someone else changed this at the same time. Reload, then try again.");
  });
});

describe("friendlyError: validation", () => {
  it("passes plain server sentences through, sentence-cased", () => {
    expect(friendlyError(server(400, "bad_request", "at most 50 items per release"))).toBe("At most 50 items per release.");
    expect(friendlyError(server(400, "bad_request", "version name must be at most 200 characters"))).toBe("Version name can be at most 200 characters.");
    expect(friendlyError(server(400, "bad_request", "version name must not be empty"))).toBe("Version name can't be empty.");
  });

  it("hides technical text such as parser errors and field names", () => {
    const tech = "The server couldn't accept that. Check what you entered and try again.";
    expect(friendlyError(server(400, "bad_request", "Failed to deserialize the JSON body into the target type: missing field `name` at line 1 column 2"))).toBe(tech);
    expect(friendlyError(server(400, "bad_request", "expires_in_days must be positive"))).toBe(tech);
    expect(friendlyError(server(400, "bad_request", "displayName must be a string"))).toBe(tech);
    expect(friendlyError(server(400, "bad_request", "unknown template `x` (blank | default | part_studio | scad)"))).toBe(tech);
  });
});

describe("friendlyError: server and network failures", () => {
  it("does not leak internal errors", () => {
    expect(friendlyError(server(500, "internal", "internal server error"))).toBe(
      "Something went wrong on the server. Try again, and if it keeps happening, contact your administrator.",
    );
  });

  it("tells a dead server from an upstream failure", () => {
    expect(friendlyError(new ApiError(502, "Bad Gateway"))).toBe(UNREACHABLE);
    expect(friendlyError(new ApiError(504, "Gateway Timeout", "<html>…</html>"))).toBe(UNREACHABLE);
    expect(friendlyError(server(502, "upstream_error", "cannot fetch discovery document: HTTP 500"))).toMatch(/sign-in or email service/);
  });

  it("recognises fetch failures, aborts and timeouts", () => {
    expect(friendlyError(new TypeError("Failed to fetch"))).toBe(UNREACHABLE);
    expect(friendlyError(new TypeError("NetworkError when attempting to fetch resource."))).toBe(UNREACHABLE);
    vi.stubGlobal("navigator", { onLine: false });
    expect(friendlyError(new TypeError("Load failed"))).toBe("You're offline. Reconnect, then try again.");
    const abort = new DOMException("The user aborted a request.", "AbortError");
    expect(friendlyError(abort)).toBe("The request was cancelled.");
    expect(isAbortError(abort)).toBe(true);
    expect(isAbortError(new Error("x"))).toBe(false);
    expect(friendlyError(new DOMException("signal timed out", "TimeoutError"))).toMatch(/^The server took too long/);
  });
});

describe("friendlyError: WebSocket rejections and browser errors", () => {
  it("maps the session's bare messages", () => {
    expect(friendlyError("a viewer cannot edit this document")).toBe("You can view this document but not edit it. Ask its owner for edit access.");
    expect(friendlyError("a commenter cannot edit this document")).toMatch(/^You can comment on this document but not edit it/);
    expect(friendlyError("nothing to undo")).toBe("There's nothing to undo.");
    expect(friendlyError("cannot undo: feature `f1` not found")).toBe("This change can't be undone: a later edit depends on it.");
    expect(friendlyError("branch `main` is protected: changes must be merged (e.g. through a design review)")).toMatch(/^“main” is protected, so it can't be edited directly/);
  });

  it("keeps the app's own plain messages and hides runtime errors", () => {
    expect(friendlyError(new Error("pick faces on two different instances"))).toBe("Pick faces on two different instances.");
    expect(friendlyError(new Error("2 item(s) could not be placed; try a larger sheet"))).toBe("2 items could not be placed. Try a larger sheet.");
    expect(friendlyError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(GENERIC);
    expect(friendlyError(new Error("RuntimeError: unreachable executed"))).toBe(GENERIC);
    expect(friendlyError(undefined)).toBe(GENERIC);
    expect(friendlyError(null)).toBe(GENERIC);
    expect(friendlyError(42)).toBe(GENERIC);
    expect(friendlyError({})).toBe(GENERIC);
  });

  it("accepts ApiError-shaped objects from other clients", () => {
    expect(friendlyError({ status: 404, message: "document not found" })).toMatch(/^This document doesn't exist/);
  });
});

describe("friendlyError: overrides", () => {
  const notFound = server(404, "not_found", "review not found");

  it("lets the caller replace a status, a code or a failure kind", () => {
    expect(friendlyError(notFound, { 404: "This review was deleted." })).toBe("This review was deleted.");
    expect(friendlyError(server(409, "conflict", "x"), { conflict: "By code.", 409: "By status." })).toBe("By code.");
    expect(friendlyError(server(409, "conflict", "x"), { 409: "By status." })).toBe("By status.");
    expect(friendlyError(new TypeError("Failed to fetch"), { network: "Saved locally; we'll retry." })).toBe("Saved locally; we'll retry.");
  });

  it("falls through when an override function returns nothing", () => {
    const only409 = (i: { status?: number }) => (i.status === 409 ? "Conflict!" : undefined);
    expect(friendlyError(notFound, { 404: only409 })).toBe("This review no longer exists, or you don't have access to it. Reload to see the latest.");
  });

  it("uses fallback only when nothing more specific applies", () => {
    expect(friendlyError(new Error("x is not a function"), { fallback: "Couldn't load reviews." })).toBe("Couldn't load reviews.");
    expect(friendlyError(notFound, { fallback: "Couldn't load reviews." })).toMatch(/^This review no longer exists/);
  });
});
