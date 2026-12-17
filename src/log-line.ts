import { redact } from "./clients/http.js";
import { collapseNewlines } from "./text.js";
import type { Json, LedgerEvent } from "./ledger/db.js";

const MAX_DETAIL = 300;

function formatDetail(detail: Json): string {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  return text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL) : text;
}

export function formatEventLine(e: LedgerEvent): string {
  const parts = [e.tsUtc.replace(/\.\d+Z$/, "Z"), e.runId, e.type];
  const fields: string[] = [];
  if (e.itemId !== null) fields.push(`item=${e.itemId}`);
  if (e.attempt !== null) fields.push(`a=${e.attempt}`);
  if (e.step !== null) fields.push(`step=${e.step}`);
  if (e.detail !== null) fields.push(formatDetail(e.detail));
  return [...parts.filter((p): p is string => p !== null), ...fields].join(" ");
}

export function formatRedactedLine(e: LedgerEvent, secrets: readonly string[]): string {
  return collapseNewlines(redact(formatEventLine(e), secrets));
}

export function describeStepResult(step: string, status: string, result: Json): string {
  const body = typeof result === "object" && result !== null && !Array.isArray(result) ? result : {};
  if (status === "skipped") {
    return `skipped${typeof body.reason === "string" ? ` (${body.reason})` : ""}`;
  }
  if (step === "verdict") {
    const verdict = typeof body.verdict === "string" ? body.verdict : "REJECT";
    return typeof body.reason_code === "string" ? `${verdict} ${body.reason_code}` : verdict;
  }
  if (body.ok === false) {
    return typeof body.reason_code === "string" ? `failed ${body.reason_code}` : "failed";
  }
  if (step === "pr_opened" && typeof body.number === "number") return `ok PR #${body.number}`;
  return "ok";
}
