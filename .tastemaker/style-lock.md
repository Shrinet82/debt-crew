# Style lock: Debt Crew dashboard

## Direction
- **Surface:** an app shell (internal ops console), not a marketing page.
- **Mood:** warm, light only, and Linear-like in shape.
  - Warm paper colours.
  - Linear's precision: hairline borders, small radii, tight type, quiet chrome, no soft blobs or gradients.
- **Thesis:** "a well-kept logbook." The night's result is the loudest thing on screen. Everything else is quiet and exact. Amber-brown is the brand and marks the repair loop.
- **Palette:** tastemaker `generate_palette.py --mood warm --mode light --seed 88` (split-complementary, base hue 59, accent hue 209), plus hand-checked status and muted tones.
- **User decision (2026-12-21):** "No, not dark. Warm and linear." A dark draft was rejected.
- **User decision (2026-12-21):** the green/red data bars were rejected and **amber shades only** was chosen. The user likes the benchmark charts (interval bars, dot plot).

## Color contract (light only, no dark mode)
| role | hex | use |
|---|---|---|
| text | `#211912` | body, headings |
| muted | `#6e625a` | labels, secondary text, axis labels |
| bg | `#fff9f4` | content canvas and cards |
| surface | `#f6eee8` | sidebar, table header, hover rows, code blocks |
| border | `#e6ded8` | every hairline, 1px |
| primary | `#a55d12` | brand, active nav bar, primary button fill, "repaired" status, focus ring |
| on-primary | `#ffffff` | text on primary fills |
| accent | `#1a7f8d` | links only (on bg) |
| ok | `#2f7a4a` | kept |
| fail | `#b4372f` | rejected |

Legal pairings (checked with `check_contrast.py --matrix`):
- **Text-safe (≥4.5):** text, muted, ok, fail and primary on bg; text, muted, ok and fail on surface; on-primary on primary, ok, fail and accent fills; accent on bg.
- **UI-safe only (3–4.5):** primary or accent on surface (no small text there); any status colour on border.
- **Status chips:** a tinted fill (the status colour at 10–12% alpha over bg), with the status colour as text, plus a 1px border at 30% alpha. Never a status colour as the only signal: always add a word or an icon.

## Data encoding (amber only, chosen by the user)
- **kept:** solid amber `#a55d12` (4.82:1 on bg).
- **rejected:** pale amber fill `#f1d9c2` with a 1px edge `#b07848` (the edge is 3.57:1 on bg, so the shape stays visible).
- **kept after repair:** amber diagonal stripes (an SVG `<pattern>`: `#a55d12` stripes on `#f1d9c2`).
- Every chart has a legend with words. A colour is never the only signal: chips always carry the word.
- `ok` and `fail` are only used for system state (live dot, errors), not for verdict bars or chips.

## Type
- No web fonts (CSP).
  - UI: `"Inter", system-ui, -apple-system, "Segoe UI", Ubuntu, sans-serif`. Inter is used if installed; the system font otherwise.
  - Data: `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace` for ids, hashes, timestamps and diffs only. Never mono body text.
- Scale (px): 12 meta, 13 tables and nav, 14 body, 15 card title, 20 page title, 32 hero KPI. Weights 400/500/600 only. Letter-spacing −0.01em on titles. `font-variant-numeric: tabular-nums` on every number.

## Shape and density
- Radius: 6px controls, 8px cards. Hairline 1px borders. No drop shadows except one subtle shadow on the chat input and popovers: `0 1px 2px rgba(33,25,18,.06)`.
- 4px grid. Nav rows 28–32px tall. Table rows 36px. Stat tile padding 16px. Card padding 20–24px. Gaps between cards are at least the card padding.
- Content max width about 1200px, left aligned next to the sidebar.

## Shell
- **Sidebar** (surface, 232px, border on the right):
  - logo mark and "Debt Crew" wordmark;
  - nav: Overview, Live, Runs, Benchmarks, Touch points, Ask the crew;
  - the active row has a text colour shift, a bg-coloured pill and a 2px primary bar on its left;
  - a footer with the target repo and the crew's live status.
  - Collapses to icons under 900px.
- **Topbar** (bg, border underneath, 48px): a breadcrumb (muted segments, current one in text colour) and, on the right, a live pill: an ok dot with "Crew running" and a gentle pulse, or a muted dot with "Idle · last run <time>".
- **Logo:** none exists. A geometric mark: a rounded square block in primary with a crescent cut-out (night plus debt block). No letter-in-a-box.

## Motion (app shell track)
- 160ms ease-out on hover and state changes.
- Rows stagger in on first load and when polling adds rows: 16ms apart, at most 12 rows.
- KPI numbers tween over 400ms when they change. Live-dot pulse. Skeleton rows while the first data loads.
- All of it gated by `prefers-reduced-motion: no-preference`. No `transition: all`, no `ease-in`, no layout-property animation.

## Assets
- Icons: inline SVG, one Lucide-style set, 16px with a 1.5px stroke, in muted or text colour.
- No photos or illustrations: this is a data tool. Visuals come from the data itself (charts, timelines, diffs).
