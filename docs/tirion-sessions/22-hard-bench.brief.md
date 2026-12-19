# Brief 22: hard benchmark set and the lessons gate

Goal: measure whether lessons help on items the fixer actually got wrong, and promote lessons only when that measurement says they help.

Context:
- Read src/bench/bench.ts, src/bench/report.ts, src/memory/bench-stats.ts, src/cli/bench-reserve.ts, src/cli/bench.ts, src/cli/bench-report.ts, src/memory/lessons.ts and the lessons db functions from brief 21, src/memory/stored.ts.
- The existing benchmark set (table benchmark_items, 20 items) is too easy: the fixer keeps about 95% of it without memory, so memory cannot show a gain. On live items the fixer fails about 37% of the time.
- The existing set and its reports must keep working exactly as now. Treat it as the set named "main".

Changes:
1. Named sets. Add a table `benchmark_sets` (item_id, set_name, reserved_utc, PRIMARY KEY (item_id, set_name)), created with CREATE TABLE IF NOT EXISTS. Set "main" keeps reading and writing benchmark_items; any other name uses benchmark_sets. Add db helpers that take a set name.
2. `bench:reserve --set hard --from-rejected [--count <n>]`: reserve items (not bench copies) that have at least one REJECT outcome, on the item itself or on one of its bench copies, with any reason except TIRION_NO_CHANGE. Order them with the existing `reserveOrder`, take up to count (default all). Like today, a set is reserved once; a second call reports "already reserved". Without `--set`, the command behaves as today (set "main", `--rule` and `--count` required).
3. `bench --set <name> --label <label> [--lessons off|promoted|candidate]`: run the paired replay over that set's items (default set "main", so today's command is unchanged). `--lessons` overrides `memory.lessons` for this run only; the "with" arm gets examples and lessons, the "without" arm gets neither (leave-one-out as in brief 21). Store the set name and lessons mode on the run (an event at start is enough) so the report can show them.
4. `bench:report --label <label>` reads the set and lessons mode of that label and builds pairs from that set's items. Show "Set:" and "Lessons:" lines in the report, and for each item the number of lessons shown in the with arm.
5. Gate: new CLI `lessons:gate --label <label>` (npm script). It builds the checkpoint for the label and:
   - if the verdict is `memory_helps`, sets every candidate lesson that was shown in that label's with arm to `promoted`, with status_note naming the label, effect and p;
   - otherwise leaves them as candidates and writes the verdict, effect and p into status_note;
   - records a `lesson_gate` event with the label, verdict, effect, p and lesson ids either way, and prints a short summary.
   - Never retires or deletes lessons. Running it twice for the same label does nothing new.
6. Tests for: reserve from rejected (bench copy rejections count, TIRION_NO_CHANGE ignored, main set untouched), set selection in bench and report, lessons override, gate promote and no-promote paths, gate repeat.

Scope: src/, test/, package.json scripts. Do not change bench-stats thresholds, CI, sonar settings, or any test you did not write in this task, except expected report text where the new lines appear.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked.
