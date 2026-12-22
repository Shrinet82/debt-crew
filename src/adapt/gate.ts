import { crewHintRow, paramsOf } from "./effective.js";
import { readBenchHint } from "../bench/bench.js";
import { buildCheckpoint } from "../bench/report.js";
import { buildRepairReport } from "../bench/repair-report.js";
import {
  getAdaptation,
  recordAdaptation,
  type Adaptation,
  type AdaptationKind,
  type AdaptationStatus,
  type Ledger,
} from "../ledger/db.js";

/*
 * Adoption rules. They are not to be changed after seeing data. The lessons and prompt_hint rules were
 * fixed before any of their adaptations was decided. The repair rule was not pre-registered: its pass mark
 * (REPAIR_ADOPT_MIN) was written on 21 Dec 2026, after the repair1 benchmark of 20 Dec 2026 was seen, so
 * later runs are what test it.
 *
 * repair: adopt when at least REPAIR_MIN_N replays were counted and the 95% Clopper-Pearson lower bound
 * of the repair rate is above REPAIR_ADOPT_MIN; reject when the upper bound is below REPAIR_ADOPT_MIN;
 * otherwise (including fewer than REPAIR_MIN_N replays) keep as a candidate.
 *
 * lessons: the with/without verdict decides: memory_helps adopts, harm_signal rejects, anything else
 * stays a candidate.
 */
export const REPAIR_ADOPT_MIN = 0.1;
export const REPAIR_MIN_N = 15;

/*
 * prompt_hint: the with arm is the hint variant, the without arm the hint in use when the run started; the same verdict rule as
 * lessons applies: memory_helps (the variant wins) adopts the variant, harm_signal rejects, anything else
 * stays a candidate.
 */
export const REPAIR_NAME = "Repair loop";
export const HINT_NAME_PREFIX = "Prompt hint";
export const LESSONS_NAME = "Lessons memory";

export interface Evidence {
  verdict: string | null;
  effect: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  n: number | null;
}

export interface Rule {
  status: AdaptationStatus;
  note: string;
}

/** The repair rule applied to a replay's counted size and the interval of its repair rate. */
export function repairRule(n: number, ciLow: number | null, ciHigh: number | null): Rule {
  if (n < REPAIR_MIN_N || ciLow === null || ciHigh === null) {
    return { status: "candidate", note: `needs at least ${REPAIR_MIN_N} counted replays, has ${n}` };
  }
  if (ciLow > REPAIR_ADOPT_MIN) {
    return { status: "adopted", note: `95% lower bound ${ciLow.toFixed(3)} is above ${REPAIR_ADOPT_MIN}` };
  }
  if (ciHigh < REPAIR_ADOPT_MIN) {
    return { status: "rejected", note: `95% upper bound ${ciHigh.toFixed(3)} is below ${REPAIR_ADOPT_MIN}` };
  }
  return { status: "candidate", note: `95% interval ${ciLow.toFixed(3)} to ${ciHigh.toFixed(3)} spans ${REPAIR_ADOPT_MIN}` };
}

/** The lessons rule applied to a with/without verdict. */
export function lessonsRule(verdict: string): Rule {
  if (verdict === "memory_helps") return { status: "adopted", note: "memory_helps" };
  if (verdict === "harm_signal") return { status: "rejected", note: "harm_signal" };
  return { status: "candidate", note: verdict };
}

/** The prompt hint rule applied to a hint compare verdict. */
export function hintRule(verdict: string): Rule {
  return lessonsRule(verdict);
}

export interface AdaptationDecision {
  adaptation: Adaptation | null;
  status: AdaptationStatus;
  repeated: boolean;
  note: string;
}

function lessonsEvidence(ledger: Ledger, label: string): Evidence {
  const { verdict, effect, interval, n } = buildCheckpoint(ledger, label).stats;
  return { verdict, effect, ciLow: interval?.low ?? null, ciHigh: interval?.high ?? null, n };
}

function repairEvidence(ledger: Ledger, label: string): Evidence {
  const { overall } = buildRepairReport(ledger, label);
  return {
    verdict: null,
    effect: overall.rate,
    ciLow: overall.interval?.low ?? null,
    ciHigh: overall.interval?.high ?? null,
    n: overall.n,
  };
}

function loadEvidence(ledger: Ledger, kind: "lessons" | "repair", label: string): Evidence {
  return kind === "repair" ? repairEvidence(ledger, label) : lessonsEvidence(ledger, label);
}

const NAMES = { repair: REPAIR_NAME, lessons: LESSONS_NAME } as const;

/** Applies the fixed rule of `kind` to the evidence and records the decision once per (kind, label). */
export function decideFromEvidence(ledger: Ledger, kind: "lessons" | "repair", label: string, evidence: Evidence): AdaptationDecision {
  const previous = getAdaptation(ledger, kind, label);
  if (previous) return { adaptation: previous, status: previous.status, repeated: true, note: previous.note ?? "" };
  const rule = kind === "repair" ? repairRule(evidence.n ?? 0, evidence.ciLow, evidence.ciHigh) : lessonsRule(evidence.verdict ?? "inconclusive");
  const { adaptation, created } = recordAdaptation(ledger, {
    kind,
    name: NAMES[kind],
    params: { label },
    status: rule.status,
    evidenceLabel: label,
    verdict: evidence.verdict,
    effect: evidence.effect,
    ciLow: evidence.ciLow,
    ciHigh: evidence.ciHigh,
    n: evidence.n,
    note: rule.note,
  });
  return { adaptation, status: adaptation.status, repeated: !created, note: adaptation.note ?? "" };
}

function paramsOfCrewHint(ledger: Ledger, variant: string): ReturnType<typeof paramsOf> {
  const row = crewHintRow(ledger, variant);
  return row ? paramsOf(row) : {};
}

function decideHint(ledger: Ledger, label: string): AdaptationDecision {
  const variant = readBenchHint(ledger, label);
  if (variant === null) {
    return { adaptation: null, status: "candidate", repeated: false, note: `label ${label} is not a hint compare run` };
  }
  const evidence = lessonsEvidence(ledger, label);
  const rule = hintRule(evidence.verdict ?? "inconclusive");
  const { adaptation, created } = recordAdaptation(ledger, {
    kind: "prompt_hint",
    name: `${HINT_NAME_PREFIX} ${variant}`,
    // A crew hint's text travels with the decision, so a night never depends on another row.
    params: { ...paramsOfCrewHint(ledger, variant), variant, label },
    status: rule.status,
    evidenceLabel: label,
    verdict: evidence.verdict,
    effect: evidence.effect,
    ciLow: evidence.ciLow,
    ciHigh: evidence.ciHigh,
    n: evidence.n,
    note: rule.note,
  });
  return { adaptation, status: adaptation.status, repeated: !created, note: adaptation.note ?? "" };
}

/**
 * Decides the adaptation of a kind from a bench label's evidence and records it. Safe to repeat: a label
 * already decided returns the recorded decision.
 */
export function decideAdaptation(ledger: Ledger, kind: AdaptationKind, label: string): AdaptationDecision {
  const previous = getAdaptation(ledger, kind, label);
  if (previous) return { adaptation: previous, status: previous.status, repeated: true, note: previous.note ?? "" };
  if (kind === "prompt_hint") return decideHint(ledger, label);
  return decideFromEvidence(ledger, kind, label, loadEvidence(ledger, kind, label));
}

const num = (v: number | null, digits: number): string => (v === null ? "n/a" : v.toFixed(digits));
const pct = (v: number | null): string => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

/** One or two lines: the decision and its evidence. */
export function formatDecision(kind: AdaptationKind, label: string, d: AdaptationDecision): string {
  const a = d.adaptation;
  const head = `${kind} ${label}: ${d.status}${d.repeated ? " (already decided)" : ""}`;
  if (a === null) return `${head}\n${d.note}\n`;
  const evidence =
    kind === "repair"
      ? `rate ${pct(a.effect)}, 95% interval ${pct(a.ciLow)} to ${pct(a.ciHigh)}, n ${a.n ?? "n/a"}`
      : `verdict ${a.verdict ?? "n/a"}, effect ${num(a.effect, 1)} points, n ${a.n ?? "n/a"}`;
  return `${head}\n${evidence}; ${d.note}\n`;
}
