import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../api/types";
import { asksForAccount, bringGuestAlong, endGuest, forgetGuestLeft, forgetSignInAsk, guestLeft, guestModeEnabled, isGuest, opensAsGuest, signedIn, startGuest } from "./guest";

const carried = vi.hoisted(() => ({ count: 0 }));
vi.mock("./guestCarry", () => ({
  bringGuestDesigns: async () => {
    carried.count++;
    await new Promise((r) => setTimeout(r, 5));
    return { path: "d/doc1/main", note: null };
  },
}));

describe("guest mode feature flag", () => {
  it("is on unless a build turns it off", () => {
    expect(guestModeEnabled(undefined, null)).toBe(true);
    expect(guestModeEnabled("", null)).toBe(true);
    expect(guestModeEnabled("on", null)).toBe(true);
    for (const off of ["off", "0", "false", "no", " OFF "]) expect(guestModeEnabled(off, null)).toBe(false);
  });

  it("lets one browser override the build, either way", () => {
    expect(guestModeEnabled("off", "on")).toBe(true);
    expect(guestModeEnabled(undefined, "off")).toBe(false);
    expect(guestModeEnabled("off", "")).toBe(false);
  });
});

describe("opening on a phone", () => {
  const visit = { phone: true, enabled: true, route: [] as string[], path: "/", search: "", hadAccount: false };

  it("goes straight in as a guest at the front door", () => {
    expect(opensAsGuest(visit)).toBe(true);
    expect(opensAsGuest({ ...visit, search: "?ref=asha&utm_source=yt" })).toBe(true);
  });

  it("keeps the sign-in page for whoever wants or needs it", () => {
    expect(opensAsGuest({ ...visit, phone: false })).toBe(false);
    expect(opensAsGuest({ ...visit, enabled: false })).toBe(false);
    expect(opensAsGuest({ ...visit, route: ["signin"] })).toBe(false);
    expect(opensAsGuest({ ...visit, route: ["signup"] })).toBe(false);
    expect(opensAsGuest({ ...visit, hadAccount: true })).toBe(false);
    expect(opensAsGuest({ ...visit, search: "?signup=ada%40example.com" })).toBe(false);
    expect(opensAsGuest({ ...visit, search: "?sso_error=1" })).toBe(false);
    // A document kept here: Back from the sign-in page returns to it.
    expect(opensAsGuest({ ...visit, route: ["d", "local-abc"], hadAccount: true })).toBe(true);
    expect(opensAsGuest({ ...visit, route: ["d", "local-abc"], phone: false })).toBe(false);
    // Someone's document, and the pages that need the server.
    expect(opensAsGuest({ ...visit, route: ["d", "doc1", "main"] })).toBe(false);
    expect(opensAsGuest({ ...visit, path: "/reset-password" })).toBe(false);
  });
});

describe("an account ends the guest session", () => {
  const store = new Map<string, string>();
  const page = { hash: "#/", pathname: "/", search: "" };
  beforeEach(() => {
    store.clear();
    carried.count = 0;
    Object.assign(page, { hash: "#/", pathname: "/", search: "" });
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    vi.stubGlobal("location", page);
    vi.stubGlobal("history", {
      state: null,
      replaceState: (_s: unknown, _t: string, url: string) => {
        const u = new URL(url, "http://x");
        Object.assign(page, { pathname: u.pathname, search: u.search, hash: u.hash });
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("wherever the sign-in form stood", () => {
    // A shared design: its form opens inside the guest session, and no page before it ended that.
    startGuest("#/share/tok");
    expect(isGuest()).toBe(true);
    signedIn();
    expect(isGuest()).toBe(false);
    expect(guestLeft()).not.toBeNull();
  });

  it("and keeps which design they were on, when the session had ended before", () => {
    startGuest("#/d/local-abc/tab1");
    endGuest("register");
    expect(isGuest()).toBe(false);
    signedIn();
    expect(guestLeft()).toMatchObject({ doc: "local-abc", tab: "tab1" });
  });

  it("without anything to bring for someone who was no guest", () => {
    signedIn();
    expect(guestLeft()).toBeNull();
  });

  it("and brings the designs once, however many pages ask", async () => {
    startGuest();
    signedIn();
    const me = {} as Me;
    expect(await Promise.all([bringGuestAlong(me), bringGuestAlong(me)])).toEqual(["d/doc1/main", "d/doc1/main"]);
    expect(await bringGuestAlong(me)).toBeNull();
    expect(carried.count).toBe(1);
    expect(guestLeft()).toBeNull();
    forgetGuestLeft();
  });

  it("asks a guest for one only where the address does", () => {
    expect(asksForAccount(["signup"], "")).toBe("register");
    expect(asksForAccount(["signin"], "")).toBe("login");
    expect(asksForAccount([], "?signup=ada%40example.com")).toBe("register");
    expect(asksForAccount([], "?sso_error=denied")).toBe("login");
    // "Start designing" on the site: a guest can.
    expect(asksForAccount([], "?signup")).toBeNull();
    expect(asksForAccount(["share", "tok"], "?ref=asha")).toBeNull();
  });

  it("and the address stops asking once it is done", () => {
    Object.assign(page, { search: "?signup=ada%40example.com&ref=asha", hash: "#/share/tok" });
    forgetSignInAsk();
    expect(page).toEqual({ pathname: "/", search: "?ref=asha", hash: "#/share/tok" });
  });
});
