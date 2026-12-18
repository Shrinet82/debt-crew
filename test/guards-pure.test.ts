import { describe, expect, it } from "vitest";
import { startHeartbeat, type HeartbeatTimers } from "../src/crew/heartbeat.js";
import { deadlineOf, firstLine, isFastFailure, totalTokens } from "../src/crew/pure.js";

describe("totalTokens", () => {
  it("reads a total, or sums input and output, or gives null", () => {
    expect(totalTokens({ total_tokens: 12 })).toBe(12);
    expect(totalTokens({ totalTokens: 7 })).toBe(7);
    expect(totalTokens({ input_tokens: 5, output_tokens: 6 })).toBe(11);
    expect(totalTokens({ outputTokens: 4 })).toBe(4);
    expect(totalTokens({})).toBeNull();
    expect(totalTokens(null)).toBeNull();
    expect(totalTokens([1])).toBeNull();
    expect(totalTokens("x")).toBeNull();
  });
});

describe("isFastFailure", () => {
  it("needs a short run and few or unknown tokens", () => {
    expect(isFastFailure(59_999, {})).toBe(true);
    expect(isFastFailure(1_000, undefined)).toBe(true);
    expect(isFastFailure(1_000, { total_tokens: 999 })).toBe(true);
    expect(isFastFailure(1_000, { total_tokens: 1_000 })).toBe(false);
    expect(isFastFailure(60_000, {})).toBe(false);
    expect(isFastFailure(1_000, {}, "failed")).toBe(true);
    expect(isFastFailure(1_000, {}, undefined)).toBe(true);
    expect(isFastFailure(1_000, {}, "completed")).toBe(false);
  });
});

describe("firstLine", () => {
  it("takes the first line or falls back to unknown", () => {
    expect(firstLine("tirion 1.2.3\nmore")).toBe("tirion 1.2.3");
    expect(firstLine("")).toBe("unknown");
    expect(firstLine("\n\nx")).toBe("unknown");
  });
});

describe("deadlineOf", () => {
  const started = Date.parse("2026-12-18T00:00:00Z");
  it("uses its own timeout when there is no window or the window is later", () => {
    expect(deadlineOf(started, 20, null)).toEqual({ at: started + 20 * 60_000, windowEnd: false });
    expect(deadlineOf(started, 20, new Date(started + 30 * 60_000))).toEqual({
      at: started + 20 * 60_000,
      windowEnd: false,
    });
  });
  it("uses the drain time when it comes first", () => {
    const drain = new Date(started + 5 * 60_000);
    expect(deadlineOf(started, 20, drain)).toEqual({ at: drain.getTime(), windowEnd: true });
  });
});

describe("startHeartbeat", () => {
  function fakeTimers() {
    const state = { fn: null as null | (() => void), ms: 0, cleared: 0, unrefs: 0 };
    const timers: HeartbeatTimers = {
      setInterval: (fn, ms) => {
        state.fn = fn;
        state.ms = ms;
        return { unref: () => state.unrefs++ };
      },
      clearInterval: () => {
        state.cleared++;
      },
    };
    return { state, timers };
  }

  it("beats on the interval, does not keep the process alive and stops once", () => {
    const { state, timers } = fakeTimers();
    let beats = 0;
    const stop = startHeartbeat(() => beats++, 30_000, timers);
    expect(state.ms).toBe(30_000);
    expect(state.unrefs).toBe(1);
    state.fn?.();
    state.fn?.();
    expect(beats).toBe(2);
    stop();
    stop();
    expect(state.cleared).toBe(1);
  });

  it("works with the real timers", async () => {
    let beats = 0;
    const stop = startHeartbeat(() => beats++, 5);
    await new Promise((r) => setTimeout(r, 40));
    stop();
    const seen = beats;
    expect(seen).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(beats).toBe(seen);
  });
});
