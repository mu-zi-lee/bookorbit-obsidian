import { describe, expect, it } from "vitest";
import { cleanFileName, formatDuration, normalizeServerUrl, parseSseData, shortId, toIsoDate } from "../src/utils";

describe("BookOrbit utility functions", () => {
  it("normalizes server URLs without changing the protocol", () => {
    expect(normalizeServerUrl(" http://nas.tailnet/ ")).toBe("http://nas.tailnet");
  });

  it("cleans file names while preserving readable Unicode", () => {
    expect(cleanFileName("书名 / 作者: A|B ")).toBe("书名 _ 作者_ A_B");
    expect(cleanFileName("...")).toBe("未命名书籍");
  });

  it("creates stable short IDs", () => {
    expect(shortId(123456789)).toBe("23456789");
    expect(shortId("book-42")).toBe("book42");
  });

  it("formats reading time", () => {
    expect(formatDuration(60)).toBe("1 分钟");
    expect(formatDuration(3660)).toBe("1 小时 1 分钟");
  });

  it("normalizes ISO dates and rejects invalid values", () => {
    expect(toIsoDate("2026-12-29T10:00:00Z")).toBe("2026-12-29");
    expect(toIsoDate("invalid")).toBeNull();
  });

  it("parses event-stream data blocks", () => {
    expect(parseSseData('data: {"type":"reading-streak","data":{"currentStreak":3}}\n\ndata: {"failed":true}\n')).toEqual([
      { type: "reading-streak", data: { currentStreak: 3 } },
      { failed: true },
    ]);
  });
});
