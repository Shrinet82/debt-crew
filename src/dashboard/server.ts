/**
 * Read-only dashboard over the ledger: HTML pages and a JSON API with the same data.
 *
 * JSON API (GET or HEAD; every response is `application/json`, times are ISO UTC strings):
 * - `GET /api`: this list of routes.
 * - `GET /api/overview[?bench=1]`: `Overview` from `./data.ts`. Run counts (live, bench), items tried, kept
 *   and rejected, first-try and final kept rates, items that needed a repair, kept fixes with PRs,
 *   rejection reasons and kept/rejected per night. Live (night) runs only unless `bench=1`.
 * - `GET /api/now`: `NowPanel`. Whether the crew looks alive, the run still going with its current item,
 *   attempt and step, and the last 50 events, newest first.
 * - `GET /api/runs`: `RunRow[]`. Every run, newest first, with tried, kept, rejected and repair counts.
 * - `GET /api/runs/<runId>`: `RunDetail`. One run and its items with final verdict, reason and PR.
 * - `GET /api/items/<itemId>`: `ItemDetail`. One item, its bench copies, per attempt its steps, diff and
 *   lessons shown, its closeout and its events.
 * - `GET /api/bench`: `BenchEntry[]`. Every benchmark label with its kind and summary.
 * - `GET /api/touch[?bench=1]`: `TouchPoints`. Tried, kept, rejected and lines changed per file,
 *   directory and Sonar rule.
 * - `GET /api/usage[?bench=1]`: `Usage` from `./usage.ts`. Token use and estimated cost per agent (fixer,
 *   dispatcher, reporter, lessons distiller, and the chat from its usage log, all time), per run with the fixer budget, per
 *   attempt and per item, with total tokens, cost per kept fix, tokens per attempt and the cache share.
 *
 * Pages take `?q=` to open a list filtered by that search. Overview, Runs, Touch points and Usage (pages and
 * their JSON routes) take `?from=YYYY-MM-DD&to=YYYY-MM-DD`, IST dates, inclusive: a run belongs to the IST date
 * it started on. An invalid range answers 400 on the API; a page falls back to All with a note.
 *
 * - `GET /api/seen`: finished live runs the user has not opened yet (`Unseen`). `POST /api/seen` with
 *   `{ runIds: [...] }` or `{ all: true }` marks runs seen in `<dataDir>/dashboard-state.json` (same Host, Origin,
 *   content-type and size checks as `/api/ask`; 503 without a data directory) and answers the `Unseen` left.
 *
 * - `POST /api/ask`: the only non-GET route; chat is on unless the dashboard runs with `--no-chat`. Body `{ question, history? }` as JSON
 *   (question at most 500 characters, up to 6 earlier `{ role: "user" | "assistant", text }` turns) answers
 *   `ChatResult` from `../agents/crew-chat.ts` plus `answerHtml`: `answer`, `citations` (runs, items, prs),
 *   `toolCalls`, `usage` (tokens, cost) and `error`. Needs a loopback Host, an Origin equal to the dashboard's
 *   own origin (403), `Content-Type: application/json` (415) and a body of at most 16 KB (413); a bad body
 *   answers 400, chat off or unavailable 503 (with the reason), a question while another is being answered 429,
 *   other methods 405.
 *
 * Unknown routes answer 404 with `{ "error": ... }`, methods other than GET and HEAD answer 405.
 * The ledger connection must be read-only; the server never writes, and chat only reads.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parseChatInput, type ChatInput, type CrewChat } from "../agents/crew-chat.js";
import { listAdaptations, type Ledger } from "../ledger/db.js";
import { readChatUsage, type ChatTotals } from "./chat-usage.js";
import { answerHtml, ASK_PATH, askPage, CHAT_OFF, isJsonContentType, isOwnOrigin, MAX_ASK_BODY, readBody } from "./ask.js";
import {
  buildNow,
  buildOverview,
  buildTouchPoints,
  getItemDetail,
  getRunDetail,
  isKept,
  itemMetrics,
  itemTimings,
  listBenchmarks,
  listEvents,
  listItemResults,
  listRuns,
  navTargets,
  runExists,
  scopeKinds,
  type RunDetail,
  type Scope,
} from "./data.js";
import { layout, type PageParts, type ShellInfo, html } from "./html.js";
import { ALL_RANGE, emptyRangeText, isAll, istDate, parseRange, presets, rangeInfo, rangeQuery, type DateRange } from "./range.js";
import { buildUnseen, recordVisit } from "./seen.js";
import { benchPage, homePage, itemPage, notFoundPage, runPage, runsPage, touchPage, type NightView } from "./pages.js";
import { buildReports, dispositionOf, download, isReportFormat, nightFilename, rangeFilename } from "./reports.js";
import { reportPage, reportsPage } from "./reports-page.js";
import { adaptPage } from "./adapt-page.js";
import { listCycles } from "../adapt/cycles.js";
import { usagePage } from "./usage-page.js";
import { buildUsage } from "./usage.js";

export interface DashboardContext {
  ledger: Ledger;
  /** owner/name of the target repo for PR links, or null to show bare PR numbers. */
  repo: string | null;
  /** The chat agent; null or absent when chat is off or unavailable. */
  chat?: CrewChat | null;
  /** Why chat is unavailable (never a credential value), shown on the Ask page and in 503 answers. */
  chatUnavailable?: string | null;
  /** The data directory; the chat usage log in it feeds the Usage page and `get_usage`. */
  dataDir?: string | null;
  /** The clock; defaults to the system time. */
  now?: () => Date;
}

const clockOf = (c: DashboardContext): Date => c.now?.() ?? new Date();
const rangeOf = (q: URLSearchParams): DateRange => parseRange(q).range;

const chatTotals = (c: DashboardContext): ChatTotals | null => (c.dataDir ? readChatUsage(c.dataDir) : null);

/** The longest search a page takes from `?q=`. */
const MAX_QUERY = 200;
const queryOf = (q: URLSearchParams): string => (q.get("q") ?? "").trim().slice(0, MAX_QUERY);

type Get<T> = (ctx: DashboardContext, query: URLSearchParams, id: string) => T | null;

export interface ApiRoute {
  path: string;
  doc: string;
  get: Get<unknown>;
  /** Takes `?from=&to=`. */
  ranged?: boolean;
}

interface PageRoute {
  path: string;
  render: Get<PageParts>;
  /** Shows the date range control and takes `?from=&to=`. */
  ranged?: boolean;
}

const scopeOf = (q: URLSearchParams): Scope => (q.get("bench") === "1" ? "all" : "live");

export const API_ROUTES: readonly ApiRoute[] = [
  { path: "/api/overview", doc: "Totals, rates, kept fixes and rejection reasons; ?bench=1 includes bench runs; ?from=&to= limits to IST dates.", get: (c, q) => buildOverview(c.ledger, c.repo, scopeOf(q), rangeOf(q)), ranged: true },
  { path: "/api/now", doc: "Liveness, the run still going, its current work and the last 50 events.", get: (c) => buildNow(c.ledger) },
  { path: "/api/runs", doc: "Every run, newest first, with item counts; ?from=&to= limits to IST dates.", get: (c, q) => listRuns(c.ledger, rangeOf(q)), ranged: true },
  { path: "/api/seen", doc: "Finished live runs not opened yet; POST { runIds } or { all: true } marks runs seen.", get: (c) => buildUnseen(c.ledger, c.dataDir) },
  { path: "/api/runs/:id", doc: "One run and its items.", get: (c, _q, id) => getRunDetail(c.ledger, id, c.repo) },
  { path: "/api/items/:id", doc: "One item with its attempts, steps, diffs, lessons and events.", get: (c, _q, id) => getItemDetail(c.ledger, id, c.repo) },
  { path: "/api/bench", doc: "Every benchmark label with its summary.", get: (c) => listBenchmarks(c.ledger) },
  { path: "/api/touch", doc: "Touch points per file, directory and rule; ?bench=1 includes bench runs.", get: (c, q) => buildTouchPoints(c.ledger, scopeOf(q), rangeOf(q)), ranged: true },
  {
    path: "/api/usage",
    doc: "Token use and estimated cost per agent, run, attempt and item; ?bench=1 includes bench runs.",
    get: (c, q) => buildUsage(c.ledger, c.repo, scopeOf(q), chatTotals(c), rangeOf(q)),
    ranged: true,
  },
];

/** How many recent events the Live page lists. */
const LIVE_EVENTS = 20;

const newestNightId = (ctx: DashboardContext, range?: DateRange): string | null => listRuns(ctx.ledger, range).find((r) => r.group === "live")?.runId ?? null;

/** The newest live night (in `range`) with its items' times, or null before the first night. */
function latestNight(ctx: DashboardContext, range?: DateRange): NightView | null {
  const id = newestNightId(ctx, range);
  const detail = id === null ? null : getRunDetail(ctx.ledger, id, ctx.repo);
  return detail === null ? null : { detail, timings: itemTimings(ctx.ledger, detail.items) };
}

const livePage = (ctx: DashboardContext, d: RunDetail, query: string): PageParts =>
  runPage(d, {
    now: buildNow(ctx.ledger),
    timings: itemTimings(ctx.ledger, d.items),
    events: listEvents(ctx.ledger, { runId: d.run.runId, minAttempt: 1, limit: LIVE_EVENTS }),
    latestItemId: navTargets(ctx.ledger).latestItemId,
    metrics: itemMetrics(ctx.ledger, d.items),
    query,
  });

function overviewPage(c: DashboardContext, q: URLSearchParams): PageParts {
  const scope = scopeOf(q);
  const range = rangeOf(q);
  const kept = listItemResults(c.ledger, { kinds: scopeKinds(scope) }, range).filter(isKept);
  return homePage(buildOverview(c.ledger, c.repo, scope, range), buildNow(c.ledger), buildTouchPoints(c.ledger, scope, range), {
    night: latestNight(c, range),
    unseen: buildUnseen(c.ledger, c.dataDir),
    bench: listBenchmarks(c.ledger),
    metrics: itemMetrics(c.ledger, kept),
    query: queryOf(q),
  });
}

const PAGE_ROUTES: readonly PageRoute[] = [
  { path: "/", render: overviewPage, ranged: true },
  { path: "/runs", render: (c, q) => runsPage(listRuns(c.ledger, rangeOf(q)), queryOf(q), new Set(buildUnseen(c.ledger, c.dataDir).runs.map((r) => r.runId))), ranged: true },
  { path: "/reports", render: (c, q) => reportsPage(buildReports(c.ledger, c.repo ?? "", rangeOf(q)), new Set(buildUnseen(c.ledger, c.dataDir).runs.map((r) => r.runId)), queryOf(q)), ranged: true },
  { path: "/reports/:id", render: (c, _q, id) => nullable(buildReports(c.ledger, c.repo ?? "", ALL_RANGE, id).nights[0] ?? null, reportPage) },
  { path: "/runs/:id", render: (c, q, id) => nullable(getRunDetail(c.ledger, id, c.repo), (d) => livePage(c, d, queryOf(q))) },
  { path: "/items/:id", render: (c, _q, id) => nullable(getItemDetail(c.ledger, id, c.repo), itemPage) },
  { path: "/bench", render: (c) => benchPage(listBenchmarks(c.ledger)) },
  { path: "/adapt", render: (c) => adaptPage(listAdaptations(c.ledger), listCycles(c.ledger)) },
  { path: "/touch", render: (c, q) => touchPage(buildTouchPoints(c.ledger, scopeOf(q), rangeOf(q)), queryOf(q)), ranged: true },
  { path: "/usage", render: (c, q) => usagePage(buildUsage(c.ledger, c.repo, scopeOf(q), chatTotals(c), rangeOf(q)), queryOf(q)), ranged: true },
  { path: "/ask", render: (c, q) => askPage(c.chat?.modelId ?? null, q.get("q") ?? "", c.chatUnavailable ?? CHAT_OFF) },
];

const ASK_DOC = "POST only: answers { question, history? } from the ledger through read-only tools; 503 when chat is off or unavailable.";

const nullable = <T, R>(v: T | null, f: (v: T) => R): R | null => (v === null ? null : f(v));

/**
 * The id a path matches a route pattern with ("" for a route without one), or null when it does not
 * match. `:id` matches one non-empty, percent-decoded path segment.
 */
export function matchRoute(pattern: string, path: string): string | null {
  const want = pattern.split("/");
  const got = path.split("/");
  if (want.length !== got.length) return null;
  let id = "";
  for (let i = 0; i < want.length; i++) {
    if (want[i] === ":id") {
      try {
        id = decodeURIComponent(got[i] ?? "");
      } catch {
        return null;
      }
      if (id === "") return null;
    } else if (want[i] !== got[i]) return null;
  }
  return id;
}

const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]", "::1"];

/** True for a Host header naming a loopback host, with or without a port; guards against DNS rebinding. */
export function isLoopbackHostHeader(header: string | undefined): boolean {
  if (header === undefined) return false;
  const host = header.startsWith("[") ? header.slice(0, header.indexOf("]") + 1) : header.replace(/:\d+$/, "");
  return LOOPBACK_HOSTS.includes(host.toLowerCase());
}

const BASE_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
};

const JSON_CSP = "default-src 'none'; frame-ancestors 'none'";

export function pageCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "img-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, csp: string, body: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    ...BASE_HEADERS,
    "content-security-policy": csp,
    "content-type": type,
    "content-length": String(Buffer.byteLength(body)),
    ...extra,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

const sendJson = (req: IncomingMessage, res: ServerResponse, status: number, data: unknown, extra?: Record<string, string>): void =>
  send(req, res, status, "application/json; charset=utf-8", JSON_CSP, JSON.stringify(data), extra);

function rangeView(ctx: DashboardContext, path: string, query: URLSearchParams): Pick<ShellInfo, "range" | "rangeQuery"> {
  const parsed = parseRange(query);
  const latest = listRuns(ctx.ledger).find((r) => r.group === "live")?.startedUtc ?? null;
  const list = presets(istDate(clockOf(ctx).toISOString()), latest);
  return { range: rangeInfo(path, query, parsed, list), rangeQuery: rangeQuery(parsed.range) };
}

function sendPage(req: IncomingMessage, res: ServerResponse, ctx: DashboardContext, status: number, page: PageParts, path = "/", query = new URLSearchParams()): void {
  const nonce = randomBytes(16).toString("base64");
  const nav = navTargets(ctx.ledger);
  const now = buildNow(ctx.ledger);
  const shell: ShellInfo = {
    repo: ctx.repo,
    lastEventUtc: now.lastEventUtc,
    liveRunId: now.run?.runId ?? newestNightId(ctx) ?? nav.latestRunId,
    unseen: buildUnseen(ctx.ledger, ctx.dataDir).count,
    ...(status === 200 ? rangeView(ctx, path, query) : {}),
  };
  const text = layout(page, nav, now.alive, nonce, shell);
  send(req, res, status, "text/html; charset=utf-8", pageCsp(nonce), text);
}

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function findRoute<R extends { path: string }>(routes: readonly R[], path: string): { route: R; id: string } | null {
  for (const route of routes) {
    const id = matchRoute(route.path, path);
    if (id !== null) return { route, id };
  }
  return null;
}

function handleApi(req: IncomingMessage, res: ServerResponse, ctx: DashboardContext, path: string, query: URLSearchParams): void {
  if (path === "/api") {
    sendJson(req, res, 200, { routes: [...API_ROUTES.map((r) => ({ path: r.path, doc: r.doc })), { path: ASK_PATH, doc: ASK_DOC }] });
    return;
  }
  const found = findRoute(API_ROUTES, path);
  const invalid = found?.route.ranged === true ? parseRange(query).error : null;
  if (invalid !== null) {
    sendJson(req, res, 400, { error: invalid });
    return;
  }
  const data = found === null ? null : found.route.get(ctx, query, found.id);
  if (data === null) sendJson(req, res, 404, { error: `not found: ${path}` });
  else sendJson(req, res, 200, data);
}

/** The page's body replaced by the empty-range text when no run of the page's kind started in the range. */
function withEmptyRange(ctx: DashboardContext, route: PageRoute, query: URLSearchParams, page: PageParts): PageParts {
  const range = rangeOf(query);
  if (isAll(range) || route.path === "/reports") return page;
  const all = scopeOf(query) === "all";
  const runs = listRuns(ctx.ledger, range).filter((r) => route.path === "/runs" || r.group === "live" || (all && r.group === "bench"));
  if (runs.length > 0) return page;
  return { ...page, body: html`<section class="card"><p class="empty">${emptyRangeText(range)}</p></section>` };
}

function handlePage(req: IncomingMessage, res: ServerResponse, ctx: DashboardContext, path: string, query: URLSearchParams, log: (line: string) => void): void {
  const found = findRoute(PAGE_ROUTES, path);
  const rendered = found === null ? null : found.route.render(ctx, query, found.id);
  if (found === null || rendered === null) {
    sendPage(req, res, ctx, 404, notFoundPage(`Nothing at ${path}.`));
    return;
  }
  if (ctx.dataDir && req.method === "GET") {
    try {
      recordVisit(ctx.dataDir, found.route.path === "/runs/:id" || found.route.path === "/reports/:id" ? [found.id] : [], clockOf(ctx).toISOString());
    } catch (e) {
      log(`dashboard: could not write the state file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const page = found.route.ranged === true ? withEmptyRange(ctx, found.route, query, { ...rendered, ranged: true }) : rendered;
  sendPage(req, res, ctx, 200, page, path, query);
}

type Refusal = readonly [status: number, error: string];

/** The 503 error of an ask while chat is off or unavailable. */
export const chatUnavailableError = (reason: string | null | undefined): string => `chat unavailable: ${reason ?? CHAT_OFF}`;

function askRefusal(ctx: DashboardContext, req: IncomingMessage): Refusal | null {
  if (req.method !== "POST") return [405, "method not allowed"];
  if (!isLoopbackHostHeader(req.headers.host)) return [403, "host not allowed"];
  if (!isOwnOrigin(req.headers.origin, req.headers.host)) return [403, "origin not allowed"];
  if (!ctx.chat) return [503, chatUnavailableError(ctx.chatUnavailable)];
  if (!isJsonContentType(req.headers["content-type"])) return [415, "content type must be application/json"];
  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The checked question, or why the request is refused. */
async function readAsk(ctx: DashboardContext, req: IncomingMessage): Promise<Refusal | { chat: CrewChat; input: ChatInput }> {
  const refused = askRefusal(ctx, req);
  const chat = ctx.chat;
  if (refused !== null || !chat) {
    req.resume();
    return refused ?? [503, chatUnavailableError(ctx.chatUnavailable)];
  }
  const text = await readBody(req, MAX_ASK_BODY);
  if (text === null) return [413, `body is larger than ${MAX_ASK_BODY} bytes`];
  const body = parseJson(text);
  if (body === undefined) return [400, "body is not valid JSON"];
  const input = parseChatInput(body);
  return typeof input === "string" ? [400, input] : { chat, input };
}

async function handleAsk(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, log: (line: string) => void): Promise<void> {
  try {
    const ask = await readAsk(ctx, req);
    if (!("chat" in ask)) {
      const [status, error] = ask;
      sendJson(req, res, status, { error }, status === 405 ? { allow: "POST" } : {});
      return;
    }
    const pending = ask.chat.tryAsk(ask.input);
    if (pending === null) {
      sendJson(req, res, 429, { error: "another question is being answered; try again shortly" });
      return;
    }
    const result = await pending;
    sendJson(req, res, 200, { ...result, answerHtml: answerHtml(result.answer, result.citations, ctx.repo).value });
  } catch (e) {
    log(`dashboard: ${req.method} ${ASK_PATH} failed: ${e instanceof Error ? e.message : String(e)}`);
    if (!res.headersSent) sendJson(req, res, 500, { error: "internal error" });
  }
}

export const SEEN_PATH = "/api/seen";

function seenRefusal(ctx: DashboardContext, req: IncomingMessage): Refusal | null {
  if (!isLoopbackHostHeader(req.headers.host)) return [403, "host not allowed"];
  if (!isOwnOrigin(req.headers.origin, req.headers.host)) return [403, "origin not allowed"];
  if (!ctx.dataDir) return [503, "seen state unavailable: no data directory"];
  if (!isJsonContentType(req.headers["content-type"])) return [415, "content type must be application/json"];
  return null;
}

const MAX_SEEN_IDS = 500;

/** The run ids a POST body marks seen, or why the body is not valid. */
function seenTargets(ctx: DashboardContext, body: unknown): string[] | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "the body must be a JSON object";
  const b = body as Record<string, unknown>;
  if (b.all !== undefined) return b.all === true ? buildUnseen(ctx.ledger, ctx.dataDir).runs.map((r) => r.runId) : "all must be true";
  const ids = b.runIds;
  if (!Array.isArray(ids) || ids.length > MAX_SEEN_IDS || !ids.every((i): i is string => typeof i === "string")) {
    return `the body needs runIds (an array of at most ${MAX_SEEN_IDS} run ids) or all: true`;
  }
  return ids.filter((id) => runExists(ctx.ledger, id));
}

async function handleSeenPost(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, log: (line: string) => void): Promise<void> {
  try {
    const refused = seenRefusal(ctx, req);
    if (refused !== null || !ctx.dataDir) {
      req.resume();
      const [status, error] = refused ?? [503, "seen state unavailable: no data directory"];
      sendJson(req, res, status, { error });
      return;
    }
    const text = await readBody(req, MAX_ASK_BODY);
    if (text === null) {
      sendJson(req, res, 413, { error: `body is larger than ${MAX_ASK_BODY} bytes` });
      return;
    }
    const body = parseJson(text);
    const targets = body === undefined ? "body is not valid JSON" : seenTargets(ctx, body);
    if (typeof targets === "string") {
      sendJson(req, res, 400, { error: targets });
      return;
    }
    recordVisit(ctx.dataDir, targets, clockOf(ctx).toISOString());
    sendJson(req, res, 200, buildUnseen(ctx.ledger, ctx.dataDir));
  } catch (e) {
    log(`dashboard: ${req.method} ${SEEN_PATH} failed: ${e instanceof Error ? e.message : String(e)}`);
    if (!res.headersSent) sendJson(req, res, 500, { error: "internal error" });
  }
}

export const REPORT_DOWNLOAD_PATH = "/reports/download";

/** `GET /reports/download?from=&to=&format=md|csv|json`, or `?run=<runId>&format=` for one night. */
function handleDownload(req: IncomingMessage, res: ServerResponse, ctx: DashboardContext, query: URLSearchParams): void {
  const format = query.get("format") ?? "md";
  if (!isReportFormat(format)) {
    sendJson(req, res, 400, { error: "format must be md, csv or json" });
    return;
  }
  const run = query.get("run");
  const parsed = parseRange(query);
  if (run === null && parsed.error !== null) {
    sendJson(req, res, 400, { error: parsed.error });
    return;
  }
  const repo = ctx.repo ?? "";
  const data = run === null ? buildReports(ctx.ledger, repo, parsed.range) : buildReports(ctx.ledger, repo, ALL_RANGE, run);
  if (run !== null && data.nights.length === 0) {
    sendJson(req, res, 404, { error: `not found: ${run}` });
    return;
  }
  const file = download(data, format, run === null ? rangeFilename(parsed.range, format) : nightFilename(run, format), run !== null);
  send(req, res, 200, file.type, JSON_CSP, file.body, { "content-disposition": dispositionOf(file.filename) });
}

/** Handles one request; exported for tests. */
export function handleRequest(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, log: (line: string) => void = () => {}): void {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = normalizePath(url.pathname);
  if (path === ASK_PATH) {
    void handleAsk(ctx, req, res, log);
    return;
  }
  if (path === SEEN_PATH && req.method === "POST") {
    void handleSeenPost(ctx, req, res, log);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(req, res, 405, { error: "method not allowed" }, { allow: path === SEEN_PATH ? "GET, HEAD, POST" : "GET, HEAD" });
    return;
  }
  if (!isLoopbackHostHeader(req.headers.host)) {
    sendJson(req, res, 403, { error: "host not allowed" });
    return;
  }
  try {
    if (path === REPORT_DOWNLOAD_PATH) handleDownload(req, res, ctx, url.searchParams);
    else if (path === "/api" || path.startsWith("/api/")) handleApi(req, res, ctx, path, url.searchParams);
    else handlePage(req, res, ctx, path, url.searchParams, log);
  } catch (e) {
    log(`dashboard: ${req.method} ${path} failed: ${e instanceof Error ? e.message : String(e)}`);
    if (!res.headersSent) sendJson(req, res, 500, { error: "internal error" });
    else res.end();
  }
}

export function createDashboardServer(ctx: DashboardContext, log?: (line: string) => void): Server {
  return createServer((req, res) => handleRequest(ctx, req, res, log));
}
