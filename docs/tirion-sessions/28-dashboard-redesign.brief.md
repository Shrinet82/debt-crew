# Brief 28: redesign the dashboard UI, warm and Linear-like

## Goal
Restyle and re-lay-out every dashboard page to the locked design in `.tastemaker/style-lock.md`, so the dashboard looks like a finished product in the demo video. **Read that file first and follow it exactly:** colours, type, spacing, radii, shell and motion. Don't invent other tokens.

## Context
- The dashboard is server-rendered HTML from `node:http` (`src/dashboard/`): `html.ts` (helpers, charts, `layout`), `pages.ts` (pages), `ask.ts` (chat page), `server.ts` (routes, CSP nonce).
  - Data comes from `src/dashboard/data.ts`. **Don't change data or routes**, only presentation.
- Hard constraints, all unchanged:
  - strict CSP with the existing nonce (one inline style and script per page);
  - no external assets, CDNs or web fonts;
  - no new dependencies;
  - all ledger text escaped through the existing `html` tag;
  - the read-only ledger.
- **The look:** warm paper colours with Linear's precision. Hairline borders, 6–8px radii, small and exact type, quiet chrome, light only. **No dark mode:** remove the `prefers-color-scheme` dark styles. No gradients, glows or big shadows.

## Shell (all pages)
- Replace the top nav with the **sidebar + topbar shell** described in the style lock:
  - a logo mark (rounded primary square with a crescent cut-out, as inline SVG) plus the "Debt Crew" wordmark;
  - sidebar nav with inline SVG icons (one Lucide-style set, 16px, 1.5px stroke);
  - a sidebar footer with the target repo and live status;
  - a topbar with breadcrumb and the live pill.
- Nav entries: Overview `/`, Live (latest run), Runs `/runs`, Benchmarks `/bench`, Touch points `/touch`, Ask the crew `/ask`. Keep "Latest item" reachable from Live and the run pages rather than in the nav.
- Collapses to icons under 900px.
- Visible focus rings (2px primary, offset 2px) on every link and control. Keyboard reachable.

## Pages: lead with what matters, show rather than tell
1. **Overview (`/`)**
   - **Top:** one line summarising the latest live night in plain words built from data, for example "night-2026-12-18 · 6h 02m · 17 tried". Then a **KPI strip**: kept / tried (big, 32px), first-try kept %, final kept %, PRs opened, rejected. Each KPI has a muted label under it, and kept and rejected use the ok and fail colours.
   - **"Night timeline":** for the latest live night, a horizontal SVG strip across the run's duration, one tick per item placed at its decision time and coloured by verdict (ok / fail / primary for kept-after-repair). An hour axis in muted 12px. Hovering a tick shows a native `<title>` tooltip with the item id, rule and verdict. Ticks link to the item.
   - **Two cards side by side:** "Why fixes were rejected" (horizontal bars by reason code) and "Most touched files" (bars, mono file names, truncated in the middle).
   - **"Experiments" card:** the repair replay headline from the benchmarks data. "Repair fixes 46.9% of failed first attempts", with an **interval bar** (a 0–100% track, a 29.1–65.3% range band in primary at low alpha, and a point at 46.9%) and "15 of 32". Next to it, a compact memory A/B line with its verdict ("Lessons memory: no measurable help, inconclusive"). All values come from data; don't hard-code numbers.
   - Remove the old generic "Charts" heading and the grid of identical boxes.
2. **Live** (run detail of the running or latest run, the existing `/runs/<id>`)
   - **Header:** run id (mono), kind chip, start → end or "running", duration, and stacked kept / rejected / repaired counts.
   - **When a run is going:** a "Now" card with the current item (rule, mono file) and a **step stepper**: claimed → worktree → fixed → checks → pushed → PR → Sonar → verdict. Done steps are ok, the current step is primary with a pulse, and steps not yet reached are muted.
   - **Items table:** verdict chip, item id (mono, linked), rule, file (mono, middle-truncated), attempts, reason, PR link, and a tiny inline duration bar.
   - Recent events in a compact feed: time (mono, muted), type, item.
3. **Runs (`/runs`):** one table. Each row has run id (mono, linked), kind chip (night / bench), started, duration, an **inline stacked bar** (kept / rejected / repaired) with counts, and kept rate. Live nights first, then bench runs with a quiet section label.
4. **Item (`/items/<id>`)**
   - **Header:** final verdict chip, item id (mono), rule, file, issue keys, "scouted in" and the runs that worked on it, plus links to the original or copies (chips with verdict colours).
   - **Attempts as a vertical timeline:** one block per attempt with a marker coloured by verdict and "Attempt 2 · repair" labels.
     - Inside each block: the step stepper with durations, the reason, and the failure evidence (build/test/lint tails, new Sonar issues) in a collapsed `<details>` with a mono, scrollable box.
     - The diff in a mono block with `+` lines tinted ok at about 8% alpha and `-` lines tinted fail at about 8% alpha.
     - The lessons shown, as small quoted notes.
   - "Ask about this" as a quiet secondary button.
5. **Benchmarks (`/bench`)**
   - Two large cards.
   - **"Repair loop":** the rate, the interval bar, "n replayed", and a by-reason table with mini interval bars.
   - **"Lessons memory":** per run, kept-with vs kept-without as a paired dot plot (two dots per row joined by a line), plus the effect with its interval, b/c and the verdict chip. Show a plain one-line verdict at the top, built from the data.
   - The label list moves to a compact table below.
6. **Touch points (`/touch`):**
   - a Sonar rules table with inline kept/rejected bars;
   - directories as horizontal bars;
   - files as a table with inline bars and mono, middle-truncated paths;
   - the live/bench toggle as a segmented control.
7. **Ask (`/ask`)**
   - A centred column, at most 760px wide.
   - **Empty state:** a short title ("Ask the crew"), one muted line ("Answers come only from the ledger, through read-only lookups"), and 4 **suggested question chips** that fill the input on click:
     - "What happened last night?"
     - "Does the repair loop work?"
     - "Which files fail most?"
     - "Why was the last item rejected?"
   - Messages: the user's question as a right-aligned muted pill; the answer as a card with the existing escaped and linked answer HTML, then a row of citation chips (runs, items, PRs), then a quiet "looked at" line with the tool names and tokens/cost.
   - **Loading state:** a skeleton card with 3 shimmering lines (reduced-motion safe) and the button disabled with "Asking…".
   - Error state shown inline in the fail colour.
   - The input is a textarea with a subtle shadow; Enter submits and Shift+Enter adds a newline.
   - Keep the model name in a muted footer line.

## States
- **Empty states with one helpful line:** "No live runs yet. Start one with `npm run night`." "No benchmarks recorded."
- **Loading:** skeleton rows while the polling panels first fetch.
- **Not found:** a calm 404 card with a link back.

## Motion
Exactly as in the style lock: 160ms ease-out, staggered rows, KPI number tween, live-dot pulse, skeleton shimmer. All gated by `prefers-reduced-motion: no-preference`. No `transition: all`, no `ease-in`, no animating width, height, top or left (use transform and opacity).

## Copy
- Plain, specific, built from data.
- **No em dashes anywhere in shipped text** (use a period, comma, colon or "·").
- No marketing phrases.

## Scope
- `src/dashboard/html.ts`, `pages.ts`, `ask.ts`, and `server.ts` (only if the layout or nonce wiring needs it). A new `src/dashboard/styles.ts` or `icons.ts` is fine. New tests.
- Don't change `data.ts` logic, routes, the API JSON, the chat agent, crew code, the schema, CI, lint or the Sonar config. No NOSONAR.
- **Existing tests:**
  - keep every visible label and value they assert (for example "needed repair", "kept after repair", headings, links, escaping, headers, status codes);
  - if a test asserts old markup that the redesign must change, stop and report which tests and why. Don't edit them.
- Keep duplication low (SonarQube Cloud fails above 3% duplicated new lines).

## Tests to add
- The shell renders the sidebar nav with all six entries and marks the active one with `aria-current="page"`.
- The Overview renders the night timeline SVG with one tick per decided item of the latest live night, and the experiments card with the repair rate from data.
- No dark-mode media query in the CSS. No `transition: all`. A reduced-motion guard exists.
- The Ask page renders 4 suggestion chips.
- Still true: CSP nonce on the only inline script and style, and ledger text escaped.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.

Stop and report if something blocks you. Do not work around a failing check.
