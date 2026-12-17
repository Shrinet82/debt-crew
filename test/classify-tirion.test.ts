import { describe, expect, it } from "vitest";
import { classifyTirion, type TirionOutcome } from "../src/classify-tirion.js";

const base: TirionOutcome = { exitCode: 0, signal: null, elapsedMs: 1000, timeoutSeconds: 600, classification: null, hasDiff: true };

describe("classifyTirion", () => {
  const cases: [string, Partial<TirionOutcome>, unknown][] = [
    ["timeout wins", { exitCode: 0, elapsedMs: 600000 }, { kind: "end", reasonCode: "TIRION_TIMEOUT" }],
    ["timeout on failure", { exitCode: 1, elapsedMs: 700000 }, { kind: "end", reasonCode: "TIRION_TIMEOUT" }],
    ["success with diff", {}, { kind: "continue" }],
    ["success no diff", { hasDiff: false }, { kind: "end", reasonCode: "TIRION_NO_CHANGE" }],
    ["permission", { exitCode: 1, classification: "permission_fail" }, { kind: "end", reasonCode: "NEEDS_PERMISSION" }],
    ["75", { exitCode: 75 }, { kind: "retry_once" }],
    ["2", { exitCode: 2 }, { kind: "misconfigured" }],
    ["3", { exitCode: 3 }, { kind: "misconfigured" }],
    ["126", { exitCode: 126 }, { kind: "misconfigured" }],
    ["127", { exitCode: 127 }, { kind: "misconfigured" }],
    ["1", { exitCode: 1 }, { kind: "end", reasonCode: "TIRION_FAILED" }],
    ["137", { exitCode: 137 }, { kind: "end", reasonCode: "TIRION_FAILED" }],
    ["other", { exitCode: 42 }, { kind: "end", reasonCode: "TIRION_FAILED" }],
    ["signal", { exitCode: null, signal: "SIGKILL" }, { kind: "end", reasonCode: "TIRION_FAILED" }],
    ["signal with 0", { exitCode: 0, signal: "SIGTERM" }, { kind: "end", reasonCode: "TIRION_FAILED" }],
  ];
  for (const [name, o, want] of cases) {
    it(name, () => expect(classifyTirion({ ...base, ...o })).toEqual(want));
  }
});
