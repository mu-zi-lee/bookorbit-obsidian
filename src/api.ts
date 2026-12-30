import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";
import { normalizeServerUrl } from "./utils";
import type {
  BookOrbitAnnotation,
  BookOrbitBook,
  BookOrbitConfig,
  BookOrbitLibrary,
  BookQueryResponse,
} from "./types";

export class BookOrbitApiError extends Error {
  readonly status: number;
  readonly endpoint: string;

  constructor(message: string, status: number, endpoint: string) {
    super(message);
    this.name = "BookOrbitApiError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

function readableStatus(status: number): string {
  if (status === 401) return "API key 无效或已过期，请在插件设置中重新保存。";
  if (status === 403) return "API key 没有访问该资源的权限，请确认它至少具备库范围 access=read 权限。";
  if (status === 404) return "BookOrbit 没有这个接口，服务端版本可能低于 3.13.0。";
  if (status === 429) return "BookOrbit 请求过于频繁，请稍后重试。";
  if (status >= 500) return `BookOrbit 服务端错误（${status}），请查看服务端日志。`;
  return `BookOrbit 请求失败（HTTP ${status}）。`;
}

function responseText(response: RequestUrlResponse): string {
  if (typeof response.text === "string") return response.text;
  return "";
}

export class BookOrbitApi {
  constructor(
    private readonly config: BookOrbitConfig,
    private readonly getApiKey: () => Promise<string | null>,
  ) {}

  get baseUrl(): string {
    return normalizeServerUrl(this.config.serverUrl);
  }

  private async request(path: string, init: Omit<RequestUrlParam, "url"> = {}): Promise<RequestUrlResponse> {
    if (!this.baseUrl) throw new Error("尚未配置 BookOrbit 服务器地址。");
    const key = await this.getApiKey();
    if (!key) throw new Error("尚未配置 BookOrbit API key。");
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Api-Key": key,
      Authorization: `Bearer ${key}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    let response: RequestUrlResponse;
    try {
      response = await requestUrl({
        ...init,
        url: `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`,
        headers,
        throw: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`无法连接 BookOrbit：${message}`);
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = responseText(response).slice(0, 300).trim();
      throw new BookOrbitApiError(detail || readableStatus(response.status), response.status, path);
    }
    return response;
  }

  async json<T>(path: string, init: Omit<RequestUrlParam, "url"> = {}): Promise<T> {
    const response = await this.request(path, init);
    try {
      return JSON.parse(responseText(response)) as T;
    } catch {
      throw new Error(`BookOrbit 返回了无法解析的 JSON：${path}`);
    }
  }

  async appInfo(): Promise<Record<string, unknown>> {
    return this.json<Record<string, unknown>>("/api/v1/app-info");
  }

  async libraries(): Promise<BookOrbitLibrary[]> {
    const response = await this.json<unknown>("/api/v1/libraries");
    if (!Array.isArray(response)) {
      throw new Error("BookOrbit 返回的书库列表格式不正确，预期为数组。");
    }
    return response.map((item, index) => {
      if (!item || typeof item !== "object") {
        throw new Error(`BookOrbit 返回的第 ${index + 1} 个书库无效。`);
      }
      const library = item as Record<string, unknown>;
      const id = Number(library.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw new Error(`BookOrbit 返回的第 ${index + 1} 个书库缺少有效 ID。`);
      }
      return { id, name: String(library.name ?? `书库 ${id}`) };
    });
  }

  private async queryLibraryBooks(
    libraryId: number,
    page: number,
    size: number,
  ): Promise<{ books: BookOrbitBook[]; total: number }> {
    const response = await this.json<BookQueryResponse>(`/api/v1/libraries/${libraryId}/books`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sort: [{ field: "title", dir: "asc" }],
        pagination: { page, size },
        collapseSeries: false,
        collapseLinked: false,
      }),
    });
    if (!Array.isArray(response.items)) {
      throw new Error(`BookOrbit 书库 ${libraryId} 的书籍响应缺少 items 列表。`);
    }
    const total = Number(response.bookTotal ?? response.total);
    if (!Number.isFinite(total) || total < 0) {
      throw new Error(`BookOrbit 书库 ${libraryId} 的书籍响应缺少有效总数。`);
    }
    return { books: response.items, total };
  }

  async bookCount(): Promise<number> {
    const libraries = await this.libraries();
    if (libraries.length === 0) return 0;
    const totals = await mapWithConcurrency(libraries, 4, async (library) => {
      const result = await this.queryLibraryBooks(library.id, 0, 1);
      return result.total;
    });
    return totals.reduce((sum, total) => sum + total, 0);
  }

  async allBooks(onPage?: (page: number, total: number) => void): Promise<BookOrbitBook[]> {
    const libraries = await this.libraries();
    if (libraries.length === 0) return [];
    const pageSize = 100;
    const firstPages = await mapWithConcurrency(libraries, 4, async (library) => ({
      library,
      result: await this.queryLibraryBooks(library.id, 0, pageSize),
    }));
    const total = firstPages.reduce((sum, entry) => sum + entry.result.total, 0);
    const books: BookOrbitBook[] = [];
    const addBooks = (libraryId: number, values: BookOrbitBook[]) => {
      for (const value of values) {
        const index = books.findIndex((book) => book.id === value.id);
        if (index < 0) {
          books.push({ ...value, libraryId, libraryIds: [libraryId] });
          continue;
        }
        const current = books[index]!;
        const libraryIds = [...new Set([...(current.libraryIds ?? [current.libraryId].filter((id): id is number => id !== undefined)), libraryId])];
        books[index] = { ...current, libraryIds };
      }
    };
    for (const entry of firstPages) addBooks(entry.library.id, entry.result.books);
    onPage?.(books.length, total);

    const remainingPages: Array<{ libraryId: number; page: number }> = [];
    for (const entry of firstPages) {
      const pageCount = Math.ceil(entry.result.total / pageSize);
      for (let page = 1; page < pageCount; page += 1) {
        remainingPages.push({ libraryId: entry.library.id, page });
      }
    }
    const nextPages = await mapWithConcurrency(remainingPages, 4, async ({ libraryId, page }) => {
      return { libraryId, result: await this.queryLibraryBooks(libraryId, page, pageSize) };
    });
    for (const { libraryId, result } of nextPages) {
      addBooks(libraryId, result.books);
      onPage?.(books.length, total);
    }
    return books;
  }

  async annotations(bookId: number, fileId?: number): Promise<BookOrbitAnnotation[]> {
    const pageSize = 100;
    const annotations: BookOrbitAnnotation[] = [];
    const seen = new Set<string>();
    let page = 1;
    let total: number | null = null;

    while (true) {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (fileId !== undefined) params.set("readerFileId", String(fileId));
      const result = await this.json<{ items?: BookOrbitAnnotation[]; total?: number } | BookOrbitAnnotation[]>(
        `/api/v1/books/${bookId}/annotations?${params.toString()}`,
      );
      if (Array.isArray(result)) {
        if (page === 1) return result;
        break;
      }
      if (!result || !Array.isArray(result.items)) {
        const keys = result && typeof result === "object" ? Object.keys(result).join(", ") : typeof result;
        throw new Error(`BookOrbit 书籍 ${bookId} 的划线响应格式不正确（收到字段：${keys || "无"}，预期 items 列表）。`);
      }

      const items = result.items;
      if (page === 1 && Number.isFinite(Number(result.total))) total = Math.max(0, Number(result.total));
      let added = 0;
      for (const annotation of items) {
        const id = annotation?.id === undefined ? JSON.stringify(annotation) : String(annotation.id);
        if (!seen.has(id)) {
          seen.add(id);
          annotations.push(annotation);
          added += 1;
        }
      }

      if (items.length === 0 || added === 0) break;
      if (total !== null && annotations.length >= total) break;
      if (total !== null && page >= Math.ceil(total / pageSize)) break;
      if (total === null && items.length < pageSize) break;
      page += 1;
    }

    return annotations;
  }

}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  callback: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await callback(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}
