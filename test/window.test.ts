import { describe, expect, it } from "vitest";
import { canStartAttempt, runDateOf, windowFor, type WindowOptions } from "../src/crew/window.js";

const options: WindowOptions = {
  start: "23:30",
  drainBy: "06:25",
  timeoutSeconds: 900,
  sonarTimeoutMinutes: 20,
};

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

describe("runDateOf", () => {
  it("uses the same IST date after 12:00 and the day before until then", () => {
    expect(runDateOf(new Date("2026-12-17T06:30:00Z"))).toBe("2026-12-17");
    expect(runDateOf(new Date("2026-12-17T06:29:00Z"))).toBe("2026-12-16");
    expect(runDateOf(new Date("2026-12-17T18:30:00Z"))).toBe("2026-12-17");
    expect(runDateOf(new Date("2026-12-17T20:00:00Z"))).toBe("2026-12-17");
  });
});

describe("windowFor", () => {
  it("places a night window from run date start to next-day drainBy", () => {
    const w = windowFor("night", new Date("2026-12-17T20:00:00Z"), options);
    expect(iso(w.start)).toBe("2026-12-17T18:00:00.000Z");
    expect(iso(w.drainBy)).toBe("2026-12-18T00:55:00.000Z");
    expect(iso(w.attemptCutoff)).toBe("2026-12-18T00:15:00.000Z");
  });

  it("keeps the previous run date after midnight", () => {
    const w = windowFor("night", new Date("2026-12-17T23:00:00Z"), options);
    expect(iso(w.start)).toBe("2026-12-17T18:00:00.000Z");
    expect(iso(w.drainBy)).toBe("2026-12-18T00:55:00.000Z");
  });

  it("ends a test run at --until later today", () => {
    const w = windowFor("test", new Date("2026-12-17T10:00:00Z"), { ...options, until: "22:00" });
    expect(iso(w.start)).toBe("2026-12-17T10:00:00.000Z");
    expect(iso(w.drainBy)).toBe("2026-12-17T16:30:00.000Z");
    expect(iso(w.attemptCutoff)).toBe("2026-12-17T15:50:00.000Z");
  });

  it("ends a chaos run tomorrow when --until has passed", () => {
    const w = windowFor("chaos", new Date("2026-12-17T10:00:00Z"), { ...options, until: "10:00" });
    expect(iso(w.drainBy)).toBe("2026-12-18T04:30:00.000Z");
  });

  it("requires --until for test and chaos runs", () => {
    expect(() => windowFor("test", new Date(), options)).toThrow("--until");
    expect(() => windowFor("test", new Date(), { ...options, until: "25:00" })).toThrow("invalid time");
  });

  it("gives demo runs no window", () => {
    const w = windowFor("demo", new Date(), options);
    expect(w).toEqual({ start: null, drainBy: null, attemptCutoff: null });
    expect(canStartAttempt(w, new Date())).toBe(true);
  });
});

describe("canStartAttempt", () => {
  const w = windowFor("night", new Date("2026-12-17T20:00:00Z"), options);
  it("is false before start and from the cutoff on", () => {
    expect(canStartAttempt(w, new Date("2026-12-17T17:59:00Z"))).toBe(false);
    expect(canStartAttempt(w, new Date("2026-12-17T18:00:00Z"))).toBe(true);
    expect(canStartAttempt(w, new Date("2026-12-18T00:14:59Z"))).toBe(true);
    expect(canStartAttempt(w, new Date("2026-12-18T00:15:00Z"))).toBe(false);
  });
});
