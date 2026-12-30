import type { RequestUrlResponse } from "obsidian";
import { beforeEach, describe, expect, it } from "vitest";
import { BookOrbitApi } from "../src/api";
import { DEFAULT_CONFIG } from "../src/types";
import { resetRequestMock, requests, setRequestHandler } from "./obsidian-mock";

function response(value: unknown): RequestUrlResponse {
  return {
    status: 200,
    text: JSON.stringify(value),
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
  } as RequestUrlResponse;
}

function book(id: number) {
  return {
    id,
    title: `Book ${id}`,
    authors: [],
    status: "reading",
    rating: null,
    readingProgress: 10,
    files: [],
  };
}

describe("BookOrbit library book API", () => {
  beforeEach(() => {
    resetRequestMock();
  });

  it("loads every accessible library using zero-based pages", async () => {
    setRequestHandler(async (params) => {
      if (params.url.endsWith("/api/v1/libraries")) {
        return response([
          { id: 7, name: "主书库" },
          { id: 9, name: "备用书库" },
        ]);
      }
      const url = new URL(params.url);
      const libraryId = Number(url.pathname.split("/").at(-2));
      const body = JSON.parse(String(params.body)) as { pagination: { page: number; size: number } };
      if (libraryId === 7 && body.pagination.page === 0) {
        return response({ items: [book(1)], total: 101, bookTotal: 101 });
      }
      if (libraryId === 7 && body.pagination.page === 1) {
        return response({ items: [book(2)], total: 101, bookTotal: 101 });
      }
      if (libraryId === 9 && body.pagination.page === 0) {
        return response({ items: [book(3)], total: 1, bookTotal: 1 });
      }
      throw new Error(`Unexpected request: ${params.url}`);
    });

    const api = new BookOrbitApi(
      { ...DEFAULT_CONFIG, serverUrl: "https://bookorbit.example" },
      async () => "test-key",
    );
    const books = await api.allBooks();

    expect(books.map((item) => item.id)).toEqual([1, 3, 2]);
    expect(books.map((item) => item.libraryIds)).toEqual([[7], [9], [7]]);
    expect(requests.some((call) => call.url.endsWith("/api/v1/libraries/7/books"))).toBe(true);
    expect(requests.some((call) => {
      if (!call.url.endsWith("/api/v1/libraries/7/books")) return false;
      return (JSON.parse(String(call.body)) as { pagination: { page: number } }).pagination.page === 1;
    })).toBe(true);
    expect(requests.every((call) => !call.url.endsWith("/api/v1/books/query"))).toBe(true);
  });

  it("does not turn a malformed book response into a successful empty library", async () => {
    setRequestHandler(async (params) => {
      if (params.url.endsWith("/api/v1/libraries")) return response([{ id: 7, name: "主书库" }]);
      return response({ results: [] });
    });
    const api = new BookOrbitApi(
      { ...DEFAULT_CONFIG, serverUrl: "https://bookorbit.example" },
      async () => "test-key",
    );

    await expect(api.allBooks()).rejects.toThrow("缺少 items 列表");
  });

  it("counts books across libraries without downloading every page", async () => {
    setRequestHandler(async (params) => {
      if (params.url.endsWith("/api/v1/libraries")) return response([{ id: 7 }, { id: 9 }]);
      const libraryId = Number(new URL(params.url).pathname.split("/").at(-2));
      return response({ items: [], total: libraryId, bookTotal: libraryId });
    });
    const api = new BookOrbitApi(
      { ...DEFAULT_CONFIG, serverUrl: "https://bookorbit.example" },
      async () => "test-key",
    );

    await expect(api.bookCount()).resolves.toBe(16);
    expect(requests).toHaveLength(3);
  });

  it("loads annotation pages of 100 and preserves the optional file filter", async () => {
    const annotation = (id: number) => ({ id, bookId: 42, text: `Highlight ${id}` });
    setRequestHandler(async (params) => {
      const url = new URL(params.url);
      expect(url.searchParams.get("readerFileId")).toBe("77");
      expect(url.searchParams.get("pageSize")).toBe("100");
      const page = Number(url.searchParams.get("page"));
      if (page === 1) return response({ items: [annotation(1), annotation(2)], total: 102 });
      if (page === 2) return response({ items: [annotation(3)], total: 102 });
      throw new Error(`Unexpected annotation page: ${page}`);
    });
    const api = new BookOrbitApi(
      { ...DEFAULT_CONFIG, serverUrl: "https://bookorbit.example" },
      async () => "test-key",
    );

    await expect(api.annotations(42, 77)).resolves.toEqual([
      annotation(1),
      annotation(2),
      annotation(3),
    ]);
    expect(requests.map((call) => new URL(call.url).searchParams.get("page"))).toEqual(["1", "2"]);
  });

  it("continues annotation pagination when the response omits total", async () => {
    const fullPage = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, text: `Highlight ${index + 1}` }));
    setRequestHandler(async (params) => {
      const page = Number(new URL(params.url).searchParams.get("page"));
      if (page === 1) return response({ items: fullPage });
      if (page === 2) return response({ items: [{ id: 101, text: "Last highlight" }] });
      throw new Error(`Unexpected annotation page: ${page}`);
    });
    const api = new BookOrbitApi(
      { ...DEFAULT_CONFIG, serverUrl: "https://bookorbit.example" },
      async () => "test-key",
    );

    const annotations = await api.annotations(42);
    expect(annotations).toHaveLength(101);
    expect(requests.map((call) => new URL(call.url).searchParams.get("page"))).toEqual(["1", "2"]);
  });

  it("reports an unexpected annotation response instead of silently treating it as no highlights", async () => {
    setRequestHandler(async () => response({ data: [{ id: 1, text: "A highlight" }], total: 1 }));
    const api = new BookOrbitApi(
      { ...DEFAULT_CONFIG, serverUrl: "https://bookorbit.example" },
      async () => "test-key",
    );

    await expect(api.annotations(42)).rejects.toThrow("划线响应格式不正确");
  });
});
