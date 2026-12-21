import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePr, runChatTool, type ChatData } from "../src/agents/crew-chat.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { answerHtml } from "../src/dashboard/markdown.js";
import { closeLedger } from "../src/ledger/db.js";
import { seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

describe("PR lookup in the chat tools", () => {
  let seeded: SeededLedger;
  let data: ChatData;

  beforeAll(() => {
    seeded = seedDashboardLedger();
    data = { ledger: openReadOnlyLedger(seeded.path), repo: "o/r" };
  });
  afterAll(() => {
    closeLedger(data.ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  const ids = (r: unknown): string[] => ((r as { items: { id: string }[] }).items ?? []).map((i) => i.id);

  it("parses PR references", () => {
    expect(parsePr(69)).toBe(69);
    expect(parsePr("#69")).toBe(69);
    expect(parsePr(" 69 ")).toBe(69);
    expect(parsePr("abc")).toBeNull();
    expect(parsePr("0")).toBeNull();
    expect(parsePr(undefined)).toBeNull();
  });

  it("find_items finds an item by PR number or #number, also by an earlier attempt's PR", () => {
    expect(ids(runChatTool(data, "find_items", { pr: 12 }))).toContain("b");
    expect(ids(runChatTool(data, "find_items", { pr: "#12" }))).toContain("b");
    expect(ids(runChatTool(data, "find_items", { pr: 11 }))).toContain("a");
    expect(ids(runChatTool(data, "find_items", { pr: 987654 }))).toEqual([]);
    expect(runChatTool(data, "find_items", { pr: "nope" }).total).toBe(0);
  });

  it("get_item resolves a PR reference when no item has that id", () => {
    const viaPr = runChatTool(data, "get_item", { itemId: "#12" });
    expect(viaPr.found).not.toBe(false);
    expect(viaPr.resolvedFrom).toBe("pr");
    expect(JSON.stringify(viaPr)).toContain('"b"');
    const digits = runChatTool(data, "get_item", { itemId: "12", diff: true });
    expect(digits.resolvedFrom).toBe("pr");
    expect(digits.itemId).toBe("b");
    expect(runChatTool(data, "get_item", { itemId: "987654" }).found).toBe(false);
  });

  it("an item id that exists wins", () => {
    const r = runChatTool(data, "get_item", { itemId: "a" });
    expect(r.resolvedFrom).toBeUndefined();
  });
});

describe("unbalanced backticks", () => {
  const none = { runs: [], items: [], prs: [] };

  it("renders a lone backtick literally and still renders later code", () => {
    expect(answerHtml("it`s fine", none, null).value).toBe("it`s fine");
    expect(answerHtml("a ` b and `c`", none, null).value).toContain("<code>c</code>");
    expect(answerHtml("a ` b and `c`", none, null).value).not.toContain("<code> b and </code>");
  });
});
