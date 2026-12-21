import { redact } from "../clients/http.js";

export const PAYLOAD_BODY_LIMIT = 60_000;
export const DISPATCH_TIMEOUT_MS = 10_000;
export const REPORT_EVENT_TYPE = "night-report";

export interface DispatchResult {
  ok: boolean;
  status?: number;
  error?: string;
}

const TRUNCATED_NOTE = "\n\n_Report truncated. The full report is on the dashboard._\n";

/** `Night report · 2026-12-21 · 3/5 kept`, read from the rendered report; unknown parts show as `?`. */
export function reportTitle(report: string): string {
  const date = /started (\d{4}-\d{2}-\d{2})T/.exec(report)?.[1] ?? "?";
  const counts = /Tried (\d+), kept (\d+)/.exec(report);
  return `Night report · ${date} · ${counts?.[2] ?? "?"}/${counts?.[1] ?? "?"} kept`;
}

/** The report cut to fit GitHub's payload limit, with a note when it was cut. */
export function capBody(report: string, limit = PAYLOAD_BODY_LIMIT): string {
  if (report.length <= limit) return report;
  return report.slice(0, Math.max(0, limit - TRUNCATED_NOTE.length)) + TRUNCATED_NOTE;
}

/**
 * Sends a `night-report` repository_dispatch so a workflow opens the issue.
 * Never throws; the token is never part of a returned error.
 */
export async function dispatchReport(
  repo: string,
  token: string,
  runId: string,
  report: string,
  fetchFn: typeof fetch = fetch,
): Promise<DispatchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/dispatches`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "debt-crew",
      },
      body: JSON.stringify({
        event_type: REPORT_EVENT_TYPE,
        client_payload: { runId, title: reportTitle(report), body: capBody(report) },
      }),
      signal: controller.signal,
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    return { ok: false, status: res.status, error: `github returned ${res.status}` };
  } catch (e) {
    const aborted = controller.signal.aborted;
    const text = aborted ? "timed out" : e instanceof Error ? e.message : String(e);
    return { ok: false, error: redact(text, [token]).slice(0, 300) };
  } finally {
    clearTimeout(timer);
  }
}
