import { decideAdaptation } from "../adapt/gate.js";
import { benchRunId } from "../bench/bench.js";
import { buildCheckpoint } from "../bench/report.js";
import { listEvents, listLessons, recordEvent, setLessonStatus, type Ledger } from "../ledger/db.js";

export interface GateResult {
  label: string;
  repeated: boolean;
  verdict: string;
  effect: number | null;
  p: number | null;
  promoted: boolean;
  lessonIds: string[];
}

const num = (v: number | null, digits: number): string => (v === null ? "n/a" : v.toFixed(digits));

export function gateNote(label: string, verdict: string, effect: number | null, p: number | null): string {
  return `bench ${label}: ${verdict}, effect ${num(effect, 1)} points, p ${num(p, 6)}`;
}

/** Promotes the candidate lessons shown in a label's with arm when memory helps; safe to repeat. */
export function runLessonGate(ledger: Ledger, label: string): GateResult {
  const runId = benchRunId(label);
  const previous = listEvents(ledger, runId).find((e) => e.type === "lesson_gate");
  const report = buildCheckpoint(ledger, label);
  const { verdict, effect, pHelps } = report.stats;
  decideAdaptation(ledger, "lessons", label);
  if (previous) {
    const d = (previous.detail ?? {}) as { lessonIds?: string[]; promoted?: boolean };
    return {
      label,
      repeated: true,
      verdict,
      effect,
      p: pHelps,
      promoted: d.promoted === true,
      lessonIds: d.lessonIds ?? [],
    };
  }
  const shown = new Set(Object.values(report.lessonsShown).flat());
  const candidates = listLessons(ledger, { statuses: ["candidate"] }).filter((l) => shown.has(l.id));
  const promoted = verdict === "memory_helps";
  const note = gateNote(label, verdict, effect, pHelps);
  for (const lesson of candidates) setLessonStatus(ledger, lesson.id, promoted ? "promoted" : "candidate", note);
  const lessonIds = candidates.map((l) => l.id);
  recordEvent(ledger, {
    runId,
    type: "lesson_gate",
    detail: { label, verdict, effect, p: pHelps, promoted, lessonIds },
  });
  return { label, repeated: false, verdict, effect, p: pHelps, promoted, lessonIds };
}

export function formatGate(r: GateResult): string {
  const head = r.repeated ? `gate already ran for ${r.label}` : `gate ran for ${r.label}`;
  const action = r.promoted ? "promoted" : "left as candidates";
  return `${head}: verdict ${r.verdict}, effect ${num(r.effect, 1)} points, p ${num(r.p, 6)}\n${r.lessonIds.length} lesson(s) ${action}${r.lessonIds.length > 0 ? `\n${r.lessonIds.join("\n")}` : ""}\n`;
}
