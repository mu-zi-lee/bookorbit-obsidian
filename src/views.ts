import { ItemView, Notice, WorkspaceLeaf } from "obsidian";
import type { BookOrbitAnnotation, BookOrbitBook, DashboardSnapshot, ReadingSession } from "./types";
import type { BookOrbitApi } from "./api";
import type { OfflineStore } from "./offline";
import { formatDuration } from "./utils";

export const READER_VIEW_TYPE = "bookorbit-reader-view";
export const DASHBOARD_VIEW_TYPE = "bookorbit-dashboard-view";

export interface ViewHost {
  api: BookOrbitApi;
  offline: OfflineStore;
  getConfig(): import("./types").BookOrbitConfig;
  saveConfig(config: import("./types").BookOrbitConfig): Promise<void>;
  saveAnnotationToMarkdown(book: BookOrbitBook, annotations: BookOrbitAnnotation[]): Promise<void>;
  openBookNote(book: BookOrbitBook): Promise<void>;
  getCachedDashboard(): Promise<DashboardSnapshot | null>;
  cacheDashboard(snapshot: DashboardSnapshot): Promise<void>;
  queueOperation(entry: import("./types").SyncQueueEntry): Promise<void>;
  flushQueue(): Promise<void>;
}

export interface ReaderState {
  bookId: number;
  fileId: number;
  cfi?: string | null;
  title?: string;
}

export class BookOrbitDashboardView extends ItemView {
  constructor(leaf: WorkspaceLeaf, private readonly host: ViewHost) {
    super(leaf);
  }

  getViewType(): string {
    return DASHBOARD_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "BookOrbit 控制面板";
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  async onOpen(): Promise<void> {
    await this.refresh();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  async refresh(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("bookorbit-dashboard");
    const header = this.contentEl.createDiv("bookorbit-dashboard-header");
    header.createEl("h1", { text: "BookOrbit 控制面板" });
    const refresh = header.createEl("button", { text: "刷新" });
    refresh.addEventListener("click", () => void this.refresh());
    const status = header.createSpan({ cls: "bookorbit-dashboard-status", text: "正在连接…" });
    let snapshot: DashboardSnapshot | null = null;
    try {
      const live = await this.host.api.dashboardSnapshot();
      snapshot = live;
      await this.host.cacheDashboard(live);
      status.setText(`已同步 ${new Date(live.fetchedAt).toLocaleString()}`);
    } catch (error) {
      snapshot = await this.host.getCachedDashboard();
      status.setText(snapshot ? `离线缓存 · ${new Date(snapshot.fetchedAt).toLocaleString()}` : "无法连接 BookOrbit");
      status.addClass("bookorbit-stale");
    }
    if (!snapshot) {
      this.contentEl.createEl("p", { text: "还没有可显示的 Dashboard 快照。请先在设置中测试连接。" });
      return;
    }
    const grid = this.contentEl.createDiv("bookorbit-dashboard-grid");
    this.renderCurrentlyReading(grid, snapshot);
    this.renderHighlights(grid, snapshot);
    this.renderTime(grid, snapshot);
    this.renderCalendar(grid, snapshot);
    this.renderStreak(grid, snapshot);
    this.renderGoal(grid, snapshot);
    this.renderSync(grid);
    const footer = this.contentEl.createDiv("bookorbit-attribution");
    footer.setText("Powered by BookOrbit · Modified for Obsidian");
  }

  private card(parent: HTMLElement, title: string): HTMLElement {
    const card = parent.createDiv("bookorbit-card");
    card.createEl("h2", { text: title });
    return card;
  }

  private renderCurrentlyReading(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const card = this.card(parent, "正在阅读");
    const data = snapshot.currentlyReading as { books?: Array<{ bookId: number; title?: string; authors?: string[]; progress?: number; fileId?: number | null; fileFormat?: string | null }> };
    const books = data?.books ?? [];
    if (!books.length) {
      card.createEl("p", { text: "暂时没有正在阅读的书。" });
      return;
    }
    for (const book of books.slice(0, 5)) {
      const row = card.createDiv("bookorbit-reading-row");
      row.createDiv("bookorbit-cover-placeholder").setText("📖");
      const text = row.createDiv();
      text.createEl("strong", { text: book.title ?? `书籍 ${book.bookId}` });
      text.createEl("span", { text: `${book.authors?.join("、") ?? ""} · ${Math.round(book.progress ?? 0)}%` });
      const open = row.createEl("button", { text: "继续阅读" });
      open.addEventListener("click", () =>
        void this.leaf.setViewState({ type: READER_VIEW_TYPE, state: { bookId: book.bookId, fileId: book.fileId ?? 0, title: book.title } }),
      );
    }
  }

  private renderHighlights(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const card = this.card(parent, "今日划线");
    const data = snapshot.highlights as { text?: string; note?: string | null; bookTitle?: string | null; chapterTitle?: string | null } | null;
    if (!data?.text) {
      card.createEl("p", { text: "今天还没有划线。" });
      return;
    }
    card.createEl("blockquote", { text: data.text });
    if (data.bookTitle) card.createEl("p", { text: `${data.bookTitle}${data.chapterTitle ? ` · ${data.chapterTitle}` : ""}` });
    if (data.note) card.createEl("p", { text: data.note });
  }

  private renderTime(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const card = this.card(parent, "阅读时长");
    const data = snapshot.timeToRead as Record<string, unknown> | null;
    const today = Number(data?.todaySeconds ?? data?.today ?? 0);
    const week = Number(data?.weekSeconds ?? data?.week ?? 0);
    const month = Number(data?.monthSeconds ?? data?.month ?? 0);
    card.createDiv({ text: `今日 ${formatDuration(today)}` });
    card.createDiv({ text: `本周 ${formatDuration(week)}` });
    card.createDiv({ text: `本月 ${formatDuration(month)}` });
  }

  private renderCalendar(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const card = this.card(parent, "本周阅读日历");
    const data = snapshot.readingStreak as { lastSevenDays?: boolean[]; dailyMinutes?: number[] } | null;
    const days = data?.lastSevenDays ?? [];
    const minutes = data?.dailyMinutes ?? [];
    const row = card.createDiv("bookorbit-calendar");
    for (let index = 0; index < 7; index += 1) {
      const day = row.createDiv({ cls: days[index] ? "bookorbit-calendar-day active" : "bookorbit-calendar-day" });
      day.setText(`${["一", "二", "三", "四", "五", "六", "日"][index]}\n${minutes[index] ?? 0}m`);
    }
  }

  private renderStreak(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const card = this.card(parent, "连续阅读");
    const data = snapshot.readingStreak as { currentStreak?: number; longestStreak?: number } | null;
    card.createEl("strong", { text: `${data?.currentStreak ?? 0} 天` });
    card.createEl("p", { text: `历史最佳 ${data?.longestStreak ?? 0} 天` });
  }

  private renderGoal(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const card = this.card(parent, "年度目标");
    const data = snapshot.readingGoal as { goalBooks?: number | null; completedBooks?: number; year?: number } | null;
    const goal = data?.goalBooks ?? this.host.getConfig().dashboardYearGoal;
    const complete = data?.completedBooks ?? 0;
    card.createEl("strong", { text: `${complete} / ${goal ?? "—"} 本` });
    card.createEl("p", { text: `${data?.year ?? new Date().getFullYear()} 年` });
  }

  private renderSync(parent: HTMLElement): void {
    const card = this.card(parent, "同步状态");
    card.createEl("p", { text: "划线、批注和阅读会话在连接恢复后自动上传。" });
    const button = card.createEl("button", { text: "立即处理离线队列" });
    button.addEventListener("click", () => void this.host.flushQueue());
  }
}

export class BookOrbitReaderView extends ItemView {
  private state: ReaderState | null = null;
  private foliate: (HTMLElement & Record<string, unknown>) | null = null;
  private annotations: BookOrbitAnnotation[] = [];
  private startedAt = Date.now();
  private lastCfi: string | null = null;
  private lastProgress = 0;
  private selectionTimer: number | null = null;
  private lastSelectionCfi: string | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly host: ViewHost) {
    super(leaf);
  }

  getViewType(): string {
    return READER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.state?.title ? `阅读：${this.state.title}` : "BookOrbit 阅读器";
  }

  getIcon(): string {
    return "book-open";
  }

  async setState(state: unknown, result: { history: boolean }): Promise<void> {
    this.state = state as ReaderState;
    await super.setState(state, result);
    await this.renderReader();
  }

  getState(): Record<string, unknown> {
    return (this.state ?? {}) as unknown as Record<string, unknown>;
  }

  async onOpen(): Promise<void> {
    if (this.state) await this.renderReader();
    else this.renderEmpty();
  }

  async onClose(): Promise<void> {
    await this.finishSession();
    this.contentEl.empty();
  }

  private renderEmpty(): void {
    this.contentEl.empty();
    this.contentEl.addClass("bookorbit-reader");
    this.contentEl.createEl("p", { text: "从 BookOrbit 控制面板、书籍笔记或命令打开一本 EPUB。" });
  }

  private async renderReader(): Promise<void> {
    if (!this.state || !this.state.bookId || !this.state.fileId) {
      this.renderEmpty();
      return;
    }
    this.contentEl.empty();
    this.contentEl.addClass("bookorbit-reader");
    const toolbar = this.contentEl.createDiv("bookorbit-reader-toolbar");
    toolbar.createEl("strong", { text: this.state.title ?? "BookOrbit EPUB" });
    const tocButton = toolbar.createEl("button", { text: "目录" });
    const prev = toolbar.createEl("button", { text: "上一页" });
    const next = toolbar.createEl("button", { text: "下一页" });
    const sync = toolbar.createEl("button", { text: "同步划线" });
    const body = this.contentEl.createDiv("bookorbit-reader-body");
    const toc = body.createDiv("bookorbit-reader-toc");
    toc.hide();
    const stage = body.createDiv("bookorbit-reader-stage");
    const sidebar = body.createDiv("bookorbit-reader-sidebar");
    const loading = stage.createEl("p", { text: "正在打开 EPUB…" });
    const resourcePath = this.resourcePath("assets/foliate/view.js");
    try {
      await loadModuleScript(resourcePath);
      const infoCacheKey = `epub-info:${this.host.api.baseUrl}:${this.state.bookId}:${this.state.fileId}`;
      let info: Record<string, unknown> | null = null;
      try {
        info = await this.host.api.epubInfo(this.state.bookId, this.state.fileId);
        await this.host.offline.putSnapshot(infoCacheKey, info);
      } catch (error) {
        info = await this.host.offline.getSnapshot<Record<string, unknown>>(infoCacheKey);
        if (!info) throw error;
      }
      const makeStreamingBook = (window as unknown as {
        makeStreamingBook?: (
          bookId: number,
          base: string,
          info: unknown,
          fetchFile: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
          bookType: null,
          fileId: number,
        ) => Promise<unknown>;
      }).makeStreamingBook;
      if (!makeStreamingBook) throw new Error("Foliate 阅读核心没有正确加载。");
      const view = document.createElement("foliate-view") as HTMLElement & Record<string, unknown>;
      view.style.cssText = "display:block;width:100%;height:100%;";
      stage.empty();
      stage.appendChild(view);
      this.foliate = view;
      const fetchFile = this.makeFetchFile();
      const book = await makeStreamingBook(this.state.bookId, "/api/v1/epub", info, fetchFile, null, this.state.fileId);
      await (view.open as (book: unknown) => Promise<void>)(book);
      loading.remove();
      this.annotations = await this.host.api.annotations(this.state.bookId, this.state.fileId);
      this.drawAnnotations();
      this.renderAnnotationSidebar(sidebar);
      this.attachReaderEvents(view, sidebar);
      const progress = await this.host.api.progress(this.state.fileId);
      if (progress) {
        this.lastProgress = progress.percentage;
        this.lastCfi = progress.text?.cfi ?? null;
      }
      if (this.state.cfi || this.lastCfi) await this.goTo(this.state.cfi ?? this.lastCfi ?? "");
    } catch (error) {
      loading.setText(error instanceof Error ? error.message : String(error));
      loading.addClass("bookorbit-reader-error");
    }
    tocButton.addEventListener("click", () => {
      toc.toggle(!toc.isShown());
      if (!toc.isShown()) return;
      toc.empty();
      const items = ((this.foliate?.book as { toc?: unknown[] } | undefined)?.toc ?? []) as Array<{ label?: string; href?: string }>;
      for (const item of items) {
        const button = toc.createEl("button", { text: item.label ?? "章节" });
        button.addEventListener("click", () => void this.goTo(item.href ?? ""));
      }
    });
    prev.addEventListener("click", () => void (this.foliate?.prev as (() => void) | undefined)?.());
    next.addEventListener("click", () => void (this.foliate?.next as (() => void) | undefined)?.());
    sync.addEventListener("click", () => void this.host.flushQueue());
  }

  private attachReaderEvents(view: HTMLElement & Record<string, unknown>, sidebar: HTMLElement): void {
    view.addEventListener("relocate", (event) => {
      const detail = (event as CustomEvent<{ cfi?: string; fraction?: number }>).detail;
      this.lastCfi = detail?.cfi ?? this.lastCfi;
      this.lastProgress = Math.round((detail?.fraction ?? 0) * 10000) / 100;
      void this.saveProgress();
    });
    view.addEventListener("show-annotation", (event) => {
      const detail = (event as CustomEvent<{ value?: string }>).detail;
      const annotation = this.annotations.find((item) => item.cfi === detail?.value);
      if (annotation) void this.goTo(annotation.cfi ?? "");
    });
    view.addEventListener("load", (event) => {
      const doc = (event as CustomEvent<{ doc?: Document }>).detail?.doc;
      if (!doc) return;
      doc.addEventListener("selectionchange", () => {
        const selection = doc.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
        const text = selection.toString().trim();
        if (!text) return;
        const range = selection.getRangeAt(0);
        const renderer = this.foliate?.renderer as { getContents?: () => Array<{ index: number }> } | undefined;
        const content = renderer?.getContents?.()?.[0];
        const getCFI = this.foliate?.getCFI as ((index: number, range: Range) => string | null) | undefined;
        const cfi = content && getCFI ? getCFI(content.index, range) : null;
        if (!cfi) return;
        if (cfi === this.lastSelectionCfi) return;
        if (this.selectionTimer !== null) window.clearTimeout(this.selectionTimer);
        this.selectionTimer = window.setTimeout(() => {
          this.selectionTimer = null;
          this.lastSelectionCfi = cfi;
          void this.createAnnotation(text, cfi, sidebar);
        }, 450);
      });
    });
  }

  private async createAnnotation(text: string, cfi: string, sidebar: HTMLElement): Promise<void> {
    const color = window.prompt("划线颜色（默认 #FACC15）", "#FACC15") || "#FACC15";
    const note = window.prompt("批注（可留空）", "") || null;
    const payload = { cfi, bookFileId: this.state?.fileId, text, color, style: "highlight", note };
    try {
      const annotation = await this.host.api.createAnnotation(this.state!.bookId, payload);
      this.annotations.push(annotation);
      this.drawAnnotations();
      sidebar.createEl("p", { text: `已保存划线：${text.slice(0, 50)}` });
      await this.host.flushQueue();
    } catch {
      await this.host.queueOperation({
        id: `annotation-create:${this.state!.bookId}:${Date.now()}`,
        kind: "annotation-create",
        createdAt: new Date().toISOString(),
        bookId: this.state?.bookId,
        fileId: this.state?.fileId,
        cfi,
        text,
        color,
        payload,
        attempts: 0,
        state: "pending",
      });
      new Notice("BookOrbit 当前离线，划线已加入待上传队列。");
    }
  }

  private drawAnnotations(): void {
    const add = this.foliate?.addAnnotation as ((annotation: { value: string }) => void) | undefined;
    if (!add) return;
    for (const annotation of this.annotations) if (annotation.cfi) add({ value: annotation.cfi });
  }

  private renderAnnotationSidebar(sidebar: HTMLElement): void {
    sidebar.empty();
    sidebar.createEl("h3", { text: `划线（${this.annotations.length}）` });
    if (!this.annotations.length) {
      sidebar.createEl("p", { text: "这本书还没有划线。" });
      return;
    }
    for (const annotation of this.annotations) {
      const row = sidebar.createDiv("bookorbit-annotation-row");
      const button = row.createEl("button", { text: annotation.text.slice(0, 90) });
      button.addEventListener("click", () => void this.goTo(annotation.cfi ?? ""));
      if (annotation.note) row.createEl("small", { text: annotation.note });
      const remove = row.createEl("button", { text: "删除" });
      remove.addClass("bookorbit-annotation-delete");
      remove.addEventListener("click", () => void this.removeAnnotation(annotation, sidebar));
    }
  }

  private async removeAnnotation(annotation: BookOrbitAnnotation, sidebar: HTMLElement): Promise<void> {
    if (!this.state || !window.confirm("删除这条划线和批注？")) return;
    try {
      await this.host.api.deleteAnnotation(this.state.bookId, annotation.id);
      const deleteAnnotation = this.foliate?.deleteAnnotation as ((payload: { value: string }) => void) | undefined;
      if (annotation.cfi) deleteAnnotation?.({ value: annotation.cfi });
      this.annotations = this.annotations.filter((item) => item.id !== annotation.id);
      this.renderAnnotationSidebar(sidebar);
      const book = await this.host.api.book(this.state.bookId);
      await this.host.saveAnnotationToMarkdown(book, this.annotations);
    } catch (error) {
      await this.host.queueOperation({
        id: `annotation-delete:${this.state.bookId}:${annotation.id}`,
        kind: "annotation-delete",
        createdAt: new Date().toISOString(),
        bookId: this.state.bookId,
        fileId: this.state.fileId,
        annotationId: annotation.id,
        cfi: annotation.cfi,
        payload: {},
        attempts: 0,
        state: "pending",
        error: error instanceof Error ? error.message : String(error),
      });
      new Notice("BookOrbit 当前离线，删除操作已加入待上传队列。");
    }
  }

  private async goTo(cfi: string): Promise<void> {
    if (!cfi) return;
    const goTo = this.foliate?.goTo as ((target: string) => Promise<unknown>) | undefined;
    await goTo?.(cfi);
  }

  private async saveProgress(): Promise<void> {
    if (!this.state) return;
    const payload = {
      fileId: this.state.fileId,
      kind: "text",
      percentage: this.lastProgress,
      editedAt: new Date().toISOString(),
      text: { cfi: this.lastCfi, page: null },
    };
    try {
      await this.host.api.saveProgress(payload);
    } catch {
      await this.host.queueOperation({
        id: `progress:${this.state.fileId}`,
        kind: "progress",
        createdAt: new Date().toISOString(),
        fileId: this.state.fileId,
        payload,
        attempts: 0,
        state: "pending",
      });
    }
  }

  private async finishSession(): Promise<void> {
    if (!this.state) return;
    const durationSeconds = Math.floor((Date.now() - this.startedAt) / 1000);
    if (durationSeconds < 10) return;
    const session: ReadingSession = {
      sessionId: crypto.randomUUID(),
      startedAt: new Date(this.startedAt).toISOString(),
      endedAt: new Date().toISOString(),
      durationSeconds,
      progressDelta: null,
      endProgress: this.lastProgress,
      sessionType: "read",
    };
    try {
      await this.host.api.saveSession(this.state.fileId, session);
    } catch {
      await this.host.queueOperation({
        id: `session:${this.state.fileId}:${session.sessionId}`,
        kind: "session",
        createdAt: new Date().toISOString(),
        fileId: this.state.fileId,
        payload: session as unknown as Record<string, unknown>,
        attempts: 0,
        state: "pending",
      });
    }
  }

  private makeFetchFile(): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
    return async (input) => {
      const raw = String(input);
      const url = new URL(raw, this.host.api.baseUrl);
      const marker = `/api/v1/epub/${this.state!.bookId}/file/`;
      const path = url.pathname.startsWith(marker) ? decodeURIComponent(url.pathname.slice(marker.length)) : "";
      const cacheKey = `epub-file:${this.host.api.baseUrl}:${this.state!.bookId}:${this.state!.fileId}:${path}`;
      try {
        const file = await this.host.api.epubFile(this.state!.bookId, this.state!.fileId, path);
        if (this.host.getConfig().cacheEnabled) {
          await this.host.offline.putEpub(cacheKey, file);
          await this.host.offline.trimEpubCache(this.host.getConfig().cacheLimitMb * 1024 * 1024);
        }
        return new Response(file);
      } catch (error) {
        const cached = this.host.getConfig().cacheEnabled ? await this.host.offline.getEpub(cacheKey) : null;
        if (cached) return new Response(cached);
        throw error;
      }
    };
  }

  private resourcePath(relative: string): string {
    const adapter = this.app.vault.adapter as unknown as { getResourcePath?: (path: string) => string };
    const pluginDir = (this.app as unknown as { plugins?: { getPlugin?: (id: string) => { manifest?: { dir?: string } } } }).plugins?.getPlugin?.(
      "bookorbit-obsidian",
    )?.manifest?.dir;
    return adapter.getResourcePath?.(`${pluginDir ?? ".obsidian/plugins/bookorbit-obsidian"}/${relative}`) ?? relative;
  }
}

async function loadModuleScript(src: string): Promise<void> {
  if (customElements.get("foliate-view") && (window as unknown as { makeStreamingBook?: unknown }).makeStreamingBook) return;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.type = "module";
    script.src = src;
    script.onload = () => setTimeout(resolve, 100);
    script.onerror = () => reject(new Error("无法加载 Foliate 阅读核心。"));
    document.head.appendChild(script);
  });
  await customElements.whenDefined("foliate-view");
}
