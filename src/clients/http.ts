export class HttpError extends Error {
  readonly status: number;
  readonly exhausted: boolean;

  constructor(message: string, status: number, exhausted = false) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.exhausted = exhausted;
  }
}

export type FetchFn = typeof fetch;

export interface RequestOptions {
  deadline?: Date;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  secrets?: string[];
  baseDelayMs?: number;
  maxWaitMs?: number;
  maxTotalMs?: number;
}

const BASE_DELAY_MS = 5_000;
const MAX_WAIT_MS = 5 * 60_000;
const MAX_TOTAL_MS = 30 * 60_000;
const FAIL_FAST = new Set([401, 403, 404]);

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text.replace(/(Bearer\s+)[^\s"',;]+/gi, "$1[redacted]");
  for (const s of secrets) {
    if (s) out = out.split(s).join("[redacted]");
  }
  return out;
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function backoffMs(attempt: number, base = BASE_DELAY_MS, cap = MAX_WAIT_MS): number {
  return Math.min(base * 2 ** attempt, cap);
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function requestJson<T = unknown>(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit = {},
  opts: RequestOptions = {},
): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const secrets = opts.secrets ?? [];
  const maxTotal = opts.maxTotalMs ?? MAX_TOTAL_MS;
  let waited = 0;

  for (let attempt = 0; ; attempt++) {
    let failure: string;
    let status = 0;
    try {
      const res = await fetchFn(url, init);
      const text = await res.text();
      if (res.ok) return (text.trim() === "" ? null : JSON.parse(text)) as T;
      status = res.status;
      failure = `HTTP ${status} for ${url}: ${text.slice(0, 500)}`;
      if (!isRetryableStatus(status)) {
        const why = FAIL_FAST.has(status) ? "" : " (not retried)";
        throw new HttpError(redact(failure + why, secrets), status);
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      failure = `Request to ${url} failed: ${describeError(err)}`;
    }

    let wait = backoffMs(attempt, opts.baseDelayMs, opts.maxWaitMs);
    wait = Math.min(wait, maxTotal - waited);
    if (opts.deadline) wait = Math.min(wait, opts.deadline.getTime() - now());
    if (wait <= 0) {
      throw new HttpError(redact(`Retries exhausted: ${failure}`, secrets), status, true);
    }
    await sleep(wait);
    waited += wait;
  }
}
