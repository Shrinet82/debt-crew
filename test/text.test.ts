import { describe, expect, it } from "vitest";
import { collapseNewlines, parsePsLine, trimTrailingSlashes } from "../src/text.js";
import { GIT_BIN, PS_BIN, SH_BIN } from "../src/system-bins.js";

describe("trimTrailingSlashes", () => {
  it("keeps text without a trailing slash", () => {
    expect(trimTrailingSlashes("https://a.b")).toBe("https://a.b");
  });
  it("removes one or several trailing slashes", () => {
    expect(trimTrailingSlashes("https://a.b/")).toBe("https://a.b");
    expect(trimTrailingSlashes("https://a.b///")).toBe("https://a.b");
  });
  it("handles empty and all-slash input", () => {
    expect(trimTrailingSlashes("")).toBe("");
    expect(trimTrailingSlashes("///")).toBe("");
  });
  it("keeps inner slashes", () => {
    expect(trimTrailingSlashes("/a//b/")).toBe("/a//b");
  });
});

describe("collapseNewlines", () => {
  it("leaves single-line text alone", () => {
    expect(collapseNewlines("a b  c\td")).toBe("a b  c\td");
  });
  it("collapses a newline with surrounding whitespace to one space", () => {
    expect(collapseNewlines("a \n  b")).toBe("a b");
    expect(collapseNewlines("a\n\n\nb")).toBe("a b");
    expect(collapseNewlines("a\r\nb")).toBe("a b");
  });
  it("handles leading and trailing newlines", () => {
    expect(collapseNewlines("\na\n")).toBe(" a ");
    expect(collapseNewlines("")).toBe("");
  });
});

describe("parsePsLine", () => {
  it("parses pid and args", () => {
    expect(parsePsLine("123 tirion run --x")).toEqual({ pid: 123, args: "tirion run --x" });
  });
  it("accepts leading spaces and repeated separators", () => {
    expect(parsePsLine("   42    sh -c  x")).toEqual({ pid: 42, args: "sh -c  x" });
  });
  it("accepts a line with no arguments after a space", () => {
    expect(parsePsLine("7 ")).toEqual({ pid: 7, args: "" });
  });
  it("rejects lines without a separator or pid", () => {
    expect(parsePsLine("7")).toBeNull();
    expect(parsePsLine("7abc x")).toBeNull();
    expect(parsePsLine("  PID COMMAND")).toBeNull();
    expect(parsePsLine("")).toBeNull();
  });
  it("rejects args containing a carriage return like the original dot", () => {
    expect(parsePsLine("7 a\rb")).toBeNull();
  });
});

describe("system bins", () => {
  it("are absolute", () => {
    for (const b of [GIT_BIN, SH_BIN, PS_BIN]) expect(b.startsWith("/")).toBe(true);
  });
});
