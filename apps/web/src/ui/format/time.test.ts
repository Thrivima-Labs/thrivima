import { describe, expect, it } from "vitest";
import { uiLocale } from "./locale";
import { absoluteTime, relativeTime } from "./time";

const UTC = { locale: "en-US", timeZone: "UTC" };
const at = (iso: string) => Date.parse(iso);
// Newer ICU puts a narrow no-break space before AM/PM; compare with plain spaces.
const spaces = (s: string) => s.replace(/\s/g, " ");

describe("relativeTime", () => {
  const now = at("2026-11-03T15:00:00Z");
  const rel = (iso: string, opts = UTC) => relativeTime(at(iso), now, opts);

  it("says just now within a minute either way", () => {
    expect(rel("2026-11-03T14:59:50Z")).toBe("just now");
    expect(rel("2026-11-03T14:59:00.001Z")).toBe("just now");
    expect(rel("2026-11-03T15:00:30Z")).toBe("just now");
    expect(relativeTime(now, now)).toBe("just now");
  });

  it("counts whole minutes, then hours on the same day", () => {
    expect(rel("2026-11-03T14:59:00Z")).toBe("1 min ago");
    expect(rel("2026-11-03T14:58:00Z")).toBe("2 min ago");
    expect(rel("2026-11-03T14:00:01Z")).toBe("59 min ago");
    expect(rel("2026-11-03T14:00:00Z")).toBe("1 hour ago");
    expect(rel("2026-11-03T11:30:00Z")).toBe("3 hours ago");
    expect(rel("2026-11-03T00:00:00Z")).toBe("15 hours ago");
  });

  it("switches to Yesterday at the calendar day, then to dates", () => {
    expect(rel("2026-11-02T23:59:00Z")).toBe("Yesterday");
    expect(rel("2026-11-02T00:00:00Z")).toBe("Yesterday");
    expect(rel("2026-11-01T23:59:00Z")).toBe("Nov 1");
    expect(rel("2026-01-01T09:00:00Z")).toBe("Jan 1");
    expect(rel("2025-12-31T09:00:00Z")).toBe("Dec 31, 2025");
  });

  it("covers the future, e.g. a link that expires", () => {
    expect(rel("2026-11-03T15:05:00Z")).toBe("in 5 min");
    expect(rel("2026-11-03T17:00:00Z")).toBe("in 2 hours");
    expect(rel("2026-11-04T10:00:00Z")).toBe("Tomorrow");
    expect(rel("2026-11-10T10:00:00Z")).toBe("Nov 10");
  });

  it("formats dates for the English locale it is given", () => {
    const gb = { locale: "en-GB", timeZone: "UTC" };
    expect(rel("2026-11-01T10:00:00Z", gb)).toBe("1 Nov");
    expect(rel("2025-12-31T10:00:00Z", gb)).toBe("31 Dec 2025");
  });

  it("decides the calendar day in the given time zone", () => {
    // 02:00 UTC is 18:00 the day before in Los Angeles, and now is 07:00 there.
    expect(rel("2026-11-03T02:00:00Z")).toBe("13 hours ago");
    expect(rel("2026-11-03T02:00:00Z", { locale: "en-US", timeZone: "America/Los_Angeles" })).toBe("Yesterday");
  });

  it("counts a 25-hour DST day as one day", () => {
    // Berlin leaves summer time on 2026-10-25, so that day runs 25 hours: 22:00Z on the 24th to 23:00Z on the 25th.
    const berlin = { locale: "en-GB", timeZone: "Europe/Berlin" };
    const late = at("2026-10-25T22:30:00Z"); // 23:30 CET
    expect(relativeTime(at("2026-10-24T22:15:00Z"), late, berlin)).toBe("24 hours ago"); // 00:15 CEST, same day
    expect(relativeTime(at("2026-10-24T21:45:00Z"), late, berlin)).toBe("Yesterday"); // 23:45 CEST on the 24th
  });

  it("accepts ISO strings and Dates, and returns an empty string for nonsense", () => {
    expect(relativeTime("2026-11-03T14:58:00Z", new Date(now))).toBe("2 min ago");
    expect(relativeTime(new Date(now - 90_000), now)).toBe("1 min ago");
    expect(relativeTime("not a date", now)).toBe("");
    expect(relativeTime(Number.NaN, now)).toBe("");
    expect(relativeTime(now, "garbage")).toBe("");
  });
});

describe("absoluteTime", () => {
  const t = at("2026-11-03T15:04:00Z");

  it("gives the full date and time for tooltips", () => {
    expect(spaces(absoluteTime(t, UTC))).toBe("Nov 3, 2026, 3:04 PM");
    expect(spaces(absoluteTime(t, { locale: "en-GB", timeZone: "UTC" }))).toBe("3 Nov 2026, 15:04");
    expect(spaces(absoluteTime(new Date(t), { locale: "en-GB", timeZone: "Asia/Kolkata" }))).toBe("3 Nov 2026, 20:34");
  });

  it("returns an empty string for an invalid time", () => {
    expect(absoluteTime("soon")).toBe("");
  });
});

describe("uiLocale", () => {
  it("keeps an English locale that names its region", () => {
    expect(uiLocale(["en-GB", "en"])).toBe("en-GB");
    expect(uiLocale(["fr-FR", "en-IN"])).toBe("en-IN");
  });

  it("formats English with the region of the user's first language", () => {
    expect(uiLocale(["de-DE", "en"])).toBe("en-DE");
    expect(uiLocale(["de"])).toBe("en-DE");
    expect(uiLocale(["hi-IN"])).toBe("en-IN");
    expect(uiLocale(["en"])).toBe("en-US");
  });

  it("falls back to en-US", () => {
    expect(uiLocale([])).toBe("en-US");
    expect(uiLocale(["not a locale!"])).toBe("en-US");
  });
});
