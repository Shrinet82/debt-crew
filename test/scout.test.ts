import { describe, expect, it } from "vitest";
import { planItems, itemId, matchesGlob, type PlanOptions } from "../src/scouts/debt.js";
import type { SonarIssue } from "../src/clients/sonar.js";

const mk = (o: Partial<SonarIssue>): SonarIssue => ({
  key: `k${Math.random()}`, rule: "ts:S1", severity: "MAJOR", type: "CODE_SMELL",
  component: "p:src/a.ts", file: "src/a.ts", line: 1, message: "m", ...o,
});
const opts: PlanOptions = {
  types: ["CODE_SMELL"], severities: ["CRITICAL", "MAJOR", "MINOR"], excludeGlobs: [],
  maxIssuesPerItem: 3, knownItemIds: [], pausedRules: [],
};
const files = (issues: SonarIssue[], o: Partial<PlanOptions> = {}) =>
  planItems(issues, { ...opts, ...o }).map((i) => i.file);

describe("planItems", () => {
  it("filters type and severity", () => {
    expect(files([mk({ type: "BUG" }), mk({ severity: "INFO" })])).toEqual([]);
  });
  it("drops always-excluded files", () => {
    const bad = ["test/a.ts", "src/tests/a.ts", "src/__tests__/a.ts", "src/a.test.ts", "src/a.spec.js", "dist/a.js",
      "src/a.min.js", "src/generated/a.ts", "package-lock.json", "web/yarn.lock"];
    expect(files(bad.map((file) => mk({ file })))).toEqual([]);
  });
  it("drops custom globs", () => {
    expect(files([mk({ file: "src/legacy/x.ts" }), mk({ file: "src/y.ts" }), mk({ file: "src/z.js" })],
      { excludeGlobs: ["src/legacy/**", "**/*.js"] })).toEqual(["src/y.ts"]);
  });
  it("drops paused rules", () => {
    expect(files([mk({ rule: "r1" }), mk({ rule: "r2" })], { pausedRules: ["r1"] })).toHaveLength(1);
  });
  it("caps issues per item, lowest lines first", () => {
    const items = planItems([5, 1, 9, 3, 2].map((line) => mk({ line })), opts);
    expect(items).toHaveLength(1);
    expect(items[0]!.issues.map((i) => i.line)).toEqual([1, 2, 3]);
  });
  it("groups by rule and file", () => {
    expect(planItems([mk({}), mk({ rule: "r2" }), mk({ file: "src/b.ts" })], opts)).toHaveLength(3);
  });
  it("has stable ids and skips known ones", () => {
    const [item] = planItems([mk({})], opts);
    expect(item!.id).toBe(itemId("ts:S1", "src/a.ts"));
    expect(item!.id).toMatch(/^[0-9a-f]{10}$/);
    expect(planItems([mk({})], { ...opts, knownItemIds: [item!.id] })).toEqual([]);
  });
  it("orders by severity, file, rule", () => {
    const items = planItems([
      mk({ severity: "MINOR", file: "src/d.ts" }),
      mk({ severity: "MAJOR", file: "src/b.ts", rule: "z" }),
      mk({ severity: "MAJOR", file: "src/b.ts", rule: "a" }),
      mk({ severity: "CRITICAL", file: "src/c.ts" }),
      mk({ severity: "MAJOR", file: "src/a.ts" }),
    ], opts);
    expect(items.map((i) => `${i.severity}:${i.file}:${i.rule}`)).toEqual([
      "CRITICAL:src/c.ts:ts:S1", "MAJOR:src/a.ts:ts:S1", "MAJOR:src/b.ts:a", "MAJOR:src/b.ts:z", "MINOR:src/d.ts:ts:S1",
    ]);
  });
  it("handles null lines and zero cap", () => {
    expect(planItems([mk({ line: null }), mk({ line: 4 })], opts)[0]!.issues.map((i) => i.line)).toEqual([4, null]);
    expect(planItems([mk({})], { ...opts, maxIssuesPerItem: 0 })).toEqual([]);
  });
  it("uses highest severity among chosen and ranks unknown last", () => {
    const [item] = planItems([mk({ severity: "MINOR", line: 1 }), mk({ severity: "CRITICAL", line: 2 })], opts);
    expect(item!.severity).toBe("CRITICAL");
    const odd = planItems([mk({ severity: "WEIRD" }), mk({ severity: "MAJOR", file: "src/b.ts" })], { ...opts, severities: ["WEIRD", "MAJOR"] });
    expect(odd.map((i) => i.severity)).toEqual(["MAJOR", "WEIRD"]);
  });
});

describe("matchesGlob", () => {
  it("handles **, * and literals", () => {
    expect(matchesGlob("a/b/c.ts", "a/**")).toBe(true);
    expect(matchesGlob("c.ts", "**/c.ts")).toBe(true);
    expect(matchesGlob("a/b/c.ts", "a/*.ts")).toBe(false);
    expect(matchesGlob("a/c.ts", "a/*.ts")).toBe(true);
    expect(matchesGlob("a/c.ts", "a/c.ts")).toBe(true);
    expect(matchesGlob("a/cxts", "a/c.ts")).toBe(false);
  });
});
