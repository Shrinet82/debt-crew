import type { ReportFacts } from "./facts.js";

const clock = (ist: string): string => ist.slice(11, 16);

function section(title: string, lines: string[]): string {
  return `## ${title}\n\n${lines.join("\n")}\n`;
}

export function renderReport(facts: ReportFacts, summary: string | null): string {
  const out: string[] = [];
  if (facts.downSinceIst !== null) out.push(`The crew was down since ${clock(facts.downSinceIst)} IST.\n`);
  out.push(`# Morning report for ${facts.runId}\n`);
  out.push(
    `Run ${facts.runId} (${facts.kind}) started ${facts.startedIst}` +
      `${facts.endedIst ? `, ended ${facts.endedIst}` : ""}. ` +
      `${facts.exitedCleanly ? "It exited cleanly." : "It did not exit cleanly."}\n`,
  );
  out.push(section("Summary", [summary ?? "Summary unavailable."]));
  if (facts.paced) {
    out.push(
      `Paced run: the crew waited ${facts.paced.minutes} minutes between issues by configuration (${facts.paced.waits} waits).\n`,
    );
  }
  out.push(
    section(
      "Kept pull requests",
      facts.keptPrs.length === 0
        ? ["None."]
        : facts.keptPrs.map((p) => `- #${p.prNumber}: ${p.url}`),
    ),
  );
  out.push(
    section("Rejected items", [
      `Tried ${facts.itemsTried}, kept ${facts.itemsKept}, rejected ${facts.itemsRejected}.`,
      ...facts.rejectedReasons.map((r) => `- ${r.count} x ${r.code}: ${r.sentence}`),
    ]),
  );
  if (facts.retries.length > 0) {
    const kept = facts.retries.filter((r) => r.kept).length;
    out.push(
      section(`Retries of earlier failures: kept ${kept} of ${facts.retries.length}`, [
        ...facts.retries.map(
          (r) =>
            `- ${r.itemId} (retry of ${r.retryOf}): was ${r.previousReason ?? "rejected"}, now ${r.kept ? "KEEP" : `REJECT${r.reason === null ? "" : ` (${r.reason})`}`}`,
        ),
      ]),
    );
  }
  out.push(
    section("Repairs", [
      `Kept after a repair round: ${facts.itemsRepaired}.`,
      ...(facts.attemptReasons.length === 0
        ? ["No attempts."]
        : facts.attemptReasons.map(
            (a) => `- attempt ${a.attempt}: ${a.reasons.map((r) => `${r.count} x ${r.code}`).join(", ")}`,
          )),
    ]),
  );
  out.push(
    section("Crashes and resumes", [
      `Resumes: ${facts.resumes}.`,
      `Stopped between runs: ${facts.stoppedBetween}.`,
      `Rule pauses: ${facts.pauses.length}${facts.pauses.length > 0 ? ` (${facts.pauses.map((p) => p.ruleKey).join(", ")})` : ""}.`,
    ]),
  );
  out.push(
    section("Memory", [
      `Snapshot size: ${facts.memorySnapshotRows ?? 0} rows.`,
      `Examples shown: ${facts.memoryExamplesShown}.`,
      `Human decisions imported: ${facts.humanDecisions}.`,
    ]),
  );
  out.push(
    section("Usage", [
      `Tirion runs: ${facts.tirionRuns}, ${facts.tirionSeconds} seconds, ${facts.tirionTokens} tokens.`,
      `Bedrock calls: ${facts.bedrockCalls}, ${facts.bedrockTokens} tokens, $${facts.bedrockCostUsd.toFixed(4)}.`,
    ]),
  );
  out.push(
    section(
      "Needs you",
      facts.needsYou.length === 0 ? ["Nothing."] : facts.needsYou.map((t) => `- ${t || "Needs your attention."}`),
    ),
  );
  return out.join("\n");
}
