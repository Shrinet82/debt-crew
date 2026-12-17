import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DISCORD_LIMIT = 1900;

export type DiscordResult = "posted" | "skipped_done" | "skipped_unset" | "failed";

/** Posts the start of the report once. The URL is never returned or logged. */
export async function postToDiscord(
  webhookUrl: string | undefined,
  report: string,
  runDir: string,
  fetchFn: typeof fetch = fetch,
): Promise<DiscordResult> {
  if (!webhookUrl) return "skipped_unset";
  const marker = join(runDir, "discord.json");
  if (existsSync(marker)) return "skipped_done";
  try {
    const url = new URL(webhookUrl);
    url.searchParams.set("wait", "true");
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: report.slice(0, DISCORD_LIMIT) }),
    });
    if (!res.ok) return "failed";
    const body = (await res.json()) as { id?: unknown };
    writeFileSync(marker, `${JSON.stringify({ messageId: String(body.id ?? "") })}\n`);
    return "posted";
  } catch {
    return "failed";
  }
}
