import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";
import { normalizeServerUrl, parseSseData } from "./utils";
import type {
  BookOrbitAnnotation,
  BookOrbitBook,
  BookOrbitCapabilities,
  BookOrbitConfig,
  BookQueryResponse,
  DashboardSnapshot,
  ReadingProgress,
  ReadingSession,
} from "./types";

const MINIMUM_VERSION = "3.13.0";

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
  if (status === 403) return "API key 没有访问该资源的权限，请确认它是库范围 access=write 的 key。";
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

  async blob(path: string, init: Omit<RequestUrlParam, "url"> = {}): Promise<Blob> {
    const response = await this.request(path, init);
    return new Blob([response.arrayBuffer], {
      type: response.headers["content-type"] ?? "application/octet-stream",
    });
  }

  async appInfo(): Promise<Record<string, unknown>> {
    return this.json<Record<string, unknown>>("/api/v1/app-info");
  }

  async capabilities(): Promise<BookOrbitCapabilities> {
    const info = await this.appInfo();
    const version = String(info.version ?? info.serverVersion ?? info.appVersion ?? "unknown");
    const features = (info.features ?? {}) as Record<string, unknown>;
    const probe = async (path: string, method: "GET" | "POST" = "GET"): Promise<boolean> => {
      try {
        if (method === "POST") {
          await this.request(path, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ widgets: ["reading-streak"] }),
          });
        } else {
          await this.request(path, { method });
        }
        return true;
      } catch (error) {
        if (error instanceof BookOrbitApiError && (error.status === 401 || error.status === 403)) throw error;
        return false;
      }
    };
    const [booksQuery, annotations, readingProgress, readingSessions, epub, dashboard] = await Promise.all([
      probe("/api/v1/books/query", "POST"),
      probe("/api/v1/books/0/annotations"),
      probe("/api/v1/reading-progress"),
      probe("/api/v1/books/files/0/sessions", "POST"),
      probe("/api/v1/epub/0/info"),
      probe("/api/v1/dashboard/widgets/stream", "POST"),
    ]);
    const warnings: string[] = [];
    if (version !== "unknown" && compareVersions(version, MINIMUM_VERSION) < 0) {
      warnings.push(`服务端版本 ${version} 低于最低验证版本 ${MINIMUM_VERSION}。`);
    }
    return {
      serverVersion: version,
      minimumVersion: MINIMUM_VERSION,
      apiKey: true,
      booksQuery,
      annotations,
      readingProgress,
      readingSessions,
      epub,
      dashboard,
      features,
      warnings,
    };
  }

  async queryBooks(page = 1, size = 100): Promise<{ books: BookOrbitBook[]; total: number }> {
    const body = {
      sort: [{ field: "title", dir: "asc" }],
      pagination: { page, size },
      collapseSeries: false,
      collapseLinked: false,
    };
    const response = await this.json<BookQueryResponse>("/api/v1/books/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const items = (response.items ?? response.books ?? []) as BookOrbitBook[];
    return { books: items, total: Number(response.total ?? items.length) };
  }

  async allBooks(onPage?: (page: number, total: number) => void): Promise<BookOrbitBook[]> {
    const first = await this.queryBooks(1, 100);
    const books = [...first.books];
    onPage?.(1, first.total);
    const pages = Math.ceil(first.total / 100);
    for (let page = 2; page <= pages; page += 1) {
      const next = await this.queryBooks(page, 100);
      books.push(...next.books);
      onPage?.(page, first.total);
    }
    return books;
  }

  async book(id: number): Promise<BookOrbitBook> {
    return this.json<BookOrbitBook>(`/api/v1/books/${id}`);
  }

  async cover(id: number, thumbnail = false): Promise<Blob> {
    return this.blob(`/api/v1/books/${id}/${thumbnail ? "thumbnail" : "cover"}`);
  }

  async annotations(bookId: number, fileId?: number): Promise<BookOrbitAnnotation[]> {
    const query = fileId ? `?readerFileId=${encodeURIComponent(String(fileId))}&page=1&pageSize=1000` : "?page=1&pageSize=1000";
    const result = await this.json<{ items?: BookOrbitAnnotation[] } | BookOrbitAnnotation[]>(`/api/v1/books/${bookId}/annotations${query}`);
    return Array.isArray(result) ? result : result.items ?? [];
  }

  async createAnnotation(bookId: number, payload: Record<string, unknown>): Promise<BookOrbitAnnotation> {
    return this.json<BookOrbitAnnotation>(`/api/v1/books/${bookId}/annotations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  async updateAnnotation(bookId: number, annotationId: number, payload: Record<string, unknown>): Promise<BookOrbitAnnotation> {
    return this.json<BookOrbitAnnotation>(`/api/v1/books/${bookId}/annotations/${annotationId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  async deleteAnnotation(bookId: number, annotationId: number): Promise<void> {
    await this.request(`/api/v1/books/${bookId}/annotations/${annotationId}`, { method: "DELETE" });
  }

  async progress(fileId: number): Promise<ReadingProgress | null> {
    const result = await this.json<{ items?: ReadingProgress[] }>(`/api/v1/reading-progress?fileId=${fileId}`);
    return result.items?.[0] ?? null;
  }

  async saveProgress(payload: Record<string, unknown>): Promise<void> {
    await this.request("/api/v1/reading-progress", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ writes: [payload] }),
    });
  }

  async saveSession(fileId: number, session: ReadingSession): Promise<void> {
    await this.request(`/api/v1/books/files/${fileId}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(session),
    });
  }

  async epubInfo(bookId: number, fileId: number): Promise<Record<string, unknown>> {
    return this.json<Record<string, unknown>>(`/api/v1/epub/${bookId}/info?fileId=${fileId}`);
  }

  async epubFile(bookId: number, fileId: number, path: string): Promise<Blob> {
    return this.blob(`/api/v1/epub/${bookId}/file/${path.split("/").map(encodeURIComponent).join("/")}?fileId=${fileId}`);
  }

  async dashboard(widgets: string[]): Promise<Record<string, unknown>[]> {
    const response = await this.request("/api/v1/dashboard/widgets/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "zh-CN" },
      body: JSON.stringify({ widgets }),
    });
    return parseSseData(responseText(response)) as Record<string, unknown>[];
  }

  async dashboardSnapshot(serverVersion?: string): Promise<DashboardSnapshot> {
    const widgetNames = ["currently-reading", "highlight-of-the-day", "reading-streak", "reading-goal", "time-to-read", "your-week"];
    const results = await this.dashboard(widgetNames);
    const byType = new Map(results.map((item) => [String(item.type), item.data]));
    return {
      fetchedAt: new Date().toISOString(),
      stale: false,
      currentlyReading: byType.get("currently-reading") ?? { books: [] },
      highlights: byType.get("highlight-of-the-day") ?? null,
      readingStreak: byType.get("reading-streak") ?? null,
      readingGoal: byType.get("reading-goal") ?? null,
      timeToRead: byType.get("time-to-read") ?? null,
      yourWeek: byType.get("your-week") ?? null,
      serverVersion,
    };
  }
}

function compareVersions(a: string, b: string): number {
  const left = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
