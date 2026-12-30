import { Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { BookOrbitApi } from "./api";
import { MarkdownSyncService, showSyncReport } from "./markdown";
import { OfflineStore } from "./offline";
import { SecretStore } from "./secrets";
import { DEFAULT_CONFIG, type BookOrbitAnnotation, type BookOrbitBook, type BookOrbitConfig, type DashboardSnapshot, type SyncQueueEntry } from "./types";
import { BookOrbitDashboardView, BookOrbitReaderView, DASHBOARD_VIEW_TYPE, READER_VIEW_TYPE, type ViewHost } from "./views";
import "./styles.css";

export default class BookOrbitPlugin extends Plugin implements ViewHost {
  config: BookOrbitConfig = DEFAULT_CONFIG;
  readonly offline = new OfflineStore();
  secrets!: SecretStore;
  private apiClient!: BookOrbitApi;
  private syncTimer: number | null = null;

  get api(): BookOrbitApi {
    return this.apiClient;
  }

  async onload(): Promise<void> {
    this.config = { ...DEFAULT_CONFIG, ...(await this.loadData() as Partial<BookOrbitConfig> | null) };
    this.secrets = new SecretStore(this.app);
    this.apiClient = new BookOrbitApi(this.config, async () => this.secrets.get(this.config.apiKeySecretName));

    this.registerView(READER_VIEW_TYPE, (leaf) => new BookOrbitReaderView(leaf, this));
    this.registerView(DASHBOARD_VIEW_TYPE, (leaf) => new BookOrbitDashboardView(leaf, this));
    this.addSettingTab(new BookOrbitSettingTab(this.app, this));
    this.addCommand({ id: "open-reader", name: "打开阅读器", callback: () => void this.openReader() });
    this.addCommand({ id: "open-dashboard", name: "打开控制面板", callback: () => void this.openDashboard() });
    this.addCommand({ id: "sync-highlights", name: "同步划线", callback: () => void this.syncHighlights() });
    this.addCommand({ id: "flush-offline-queue", name: "处理离线队列", callback: () => void this.flushQueue() });
    this.addRibbonIcon("book-open", "打开 BookOrbit 阅读器", () => void this.openReader());
    this.addRibbonIcon("layout-dashboard", "打开 BookOrbit 控制面板", () => void this.openDashboard());
    this.app.workspace.onLayoutReady(() => {
      if (this.config.autoSyncOnStartup) void this.syncHighlights();
      this.configureSyncTimer();
    });
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      if (file?.path.endsWith(".md")) return;
    }));
  }

  async onunload(): Promise<void> {
    if (this.syncTimer !== null) window.clearInterval(this.syncTimer);
    this.app.workspace.detachLeavesOfType(READER_VIEW_TYPE);
    this.app.workspace.detachLeavesOfType(DASHBOARD_VIEW_TYPE);
  }

  getConfig(): BookOrbitConfig {
    return this.config;
  }

  async saveConfig(config: BookOrbitConfig): Promise<void> {
    this.config = { ...config };
    await this.saveData(this.config);
    this.configureSyncTimer();
  }

  async openReader(state?: { bookId: number; fileId: number; cfi?: string | null; title?: string }): Promise<void> {
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: READER_VIEW_TYPE, active: true, state: state ?? { bookId: 0, fileId: 0 } });
    this.app.workspace.revealLeaf(leaf);
  }

  async openDashboard(): Promise<void> {
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: DASHBOARD_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  async syncHighlights(): Promise<void> {
    const sync = new MarkdownSyncService({
      app: this.app,
      api: this.apiClient,
      config: this.config,
      notify: (message) => new Notice(message),
      onProgress: (current, total) => {
        if (total > 0 && current % 25 === 0) new Notice(`BookOrbit 正在同步 ${current}/${total}…`, 2000);
      },
    });
    const report = await sync.sync();
    showSyncReport(report);
  }

  async saveAnnotationToMarkdown(book: BookOrbitBook, annotations: BookOrbitAnnotation[]): Promise<void> {
    const sync = new MarkdownSyncService({ app: this.app, api: this.apiClient, config: this.config });
    await sync.syncBook(book, annotations);
  }

  async openBookNote(book: BookOrbitBook): Promise<void> {
    const title = book.title?.trim() || `BookOrbit 书籍 ${book.id}`;
    const author = book.authors?.filter(Boolean).join(", ") || "未知作者";
    const pathPrefix = `${this.config.syncFolder}/${title} - ${author}.md`;
    const abstract = this.app.vault.getAbstractFileByPath(pathPrefix);
    if (abstract) {
      await this.app.workspace.getLeaf("tab").openFile(abstract as never);
      return;
    }
    await this.syncHighlights();
  }

  async getCachedDashboard(): Promise<DashboardSnapshot | null> {
    return this.offline.getSnapshot<DashboardSnapshot>("dashboard");
  }

  async cacheDashboard(snapshot: DashboardSnapshot): Promise<void> {
    await this.offline.putSnapshot("dashboard", snapshot);
  }

  async queueOperation(entry: SyncQueueEntry): Promise<void> {
    await this.offline.putQueue(entry);
  }

  async flushQueue(): Promise<void> {
    const queue = await this.offline.listQueue();
    if (!queue.length) {
      new Notice("BookOrbit：离线队列为空。");
      return;
    }
    let completed = 0;
    for (const entry of queue) {
      if (entry.state !== "pending") continue;
      try {
        if (entry.kind === "annotation-create" && entry.bookId) {
          const existing = await this.apiClient.annotations(entry.bookId, entry.fileId);
          const duplicate = existing.find(
            (annotation) =>
              annotation.cfi === entry.cfi &&
              annotation.text === entry.text &&
              annotation.color === entry.color,
          );
          const annotation = duplicate ?? (await this.apiClient.createAnnotation(entry.bookId, entry.payload));
          const book = await this.apiClient.book(entry.bookId);
          await this.saveAnnotationToMarkdown(book, [...existing.filter((item) => item.id !== annotation.id), annotation]);
        } else if (entry.kind === "annotation-update" && entry.bookId && entry.annotationId) {
          await this.apiClient.updateAnnotation(entry.bookId, entry.annotationId, entry.payload);
        } else if (entry.kind === "annotation-delete" && entry.bookId && entry.annotationId) {
          await this.apiClient.deleteAnnotation(entry.bookId, entry.annotationId);
        } else if (entry.kind === "progress" && entry.payload) {
          await this.apiClient.saveProgress(entry.payload);
        } else if (entry.kind === "session" && entry.fileId) {
          await this.apiClient.saveSession(entry.fileId, entry.payload as unknown as import("./types").ReadingSession);
        }
        await this.offline.removeQueue(entry.id);
        completed += 1;
      } catch (error) {
        entry.attempts += 1;
        entry.error = error instanceof Error ? error.message : String(error);
        await this.offline.updateQueue(entry);
      }
    }
    new Notice(`BookOrbit：离线队列处理完成，成功 ${completed}，剩余 ${(await this.offline.listQueue()).length}。`);
  }

  private configureSyncTimer(): void {
    if (this.syncTimer !== null) window.clearInterval(this.syncTimer);
    this.syncTimer = null;
    if (this.config.syncIntervalMinutes > 0) {
      this.syncTimer = window.setInterval(() => void this.syncHighlights(), this.config.syncIntervalMinutes * 60_000);
    }
  }
}

class BookOrbitSettingTab extends PluginSettingTab {
  constructor(app: import("obsidian").App, private readonly plugin: BookOrbitPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "BookOrbit × Obsidian" });
    containerEl.createEl("p", { text: "API key 只保存在 Obsidian SecretStorage，不会写入 data.json。" });
    new Setting(containerEl)
      .setName("服务器地址")
      .setDesc("支持 http 内网地址、Tailscale 域名或 https 地址。")
      .addText((text) =>
        text.setPlaceholder("http://bookorbit.local").setValue(this.plugin.config.serverUrl).onChange(async (value) => {
          this.plugin.config.serverUrl = value.trim();
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(containerEl)
      .setName("API key")
      .setDesc("需要库范围 access=write 的 API key，不要求管理员权限。")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("粘贴 API key");
        text.onChange((value) => {
          if (value.trim()) this.plugin.secrets.set(this.plugin.config.apiKeySecretName, value.trim());
        });
      });
    new Setting(containerEl)
      .setName("测试连接")
      .setDesc("读取服务端版本、接口能力和书籍总数。")
      .addButton((button) =>
        button.setButtonText("测试").onClick(async () => {
          button.setDisabled(true);
          try {
            const capabilities = await this.plugin.api.capabilities();
            const books = await this.plugin.api.queryBooks(1, 1);
            new Notice(`连接成功：BookOrbit ${capabilities.serverVersion}，${books.total} 本书。`);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error), 10000);
          } finally {
            button.setDisabled(false);
          }
        }),
      );
    new Setting(containerEl)
      .setName("同步目标文件夹")
      .addText((text) =>
        text.setValue(this.plugin.config.syncFolder).onChange(async (value) => {
          this.plugin.config.syncFolder = value.trim() || "读书";
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(containerEl)
      .setName("同步范围")
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ all: "全部书籍", highlights: "有划线的书", reading: "有划线或在读" })
          .setValue(this.plugin.config.syncScope)
          .onChange(async (value) => {
            this.plugin.config.syncScope = value as BookOrbitConfig["syncScope"];
            await this.plugin.saveConfig(this.plugin.config);
          }),
      );
    new Setting(containerEl)
      .setName("启动时自动同步")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.config.autoSyncOnStartup).onChange(async (value) => {
          this.plugin.config.autoSyncOnStartup = value;
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(containerEl)
      .setName("定时同步间隔（分钟）")
      .setDesc("填写 0 关闭定时同步。")
      .addText((text) =>
        text.setValue(String(this.plugin.config.syncIntervalMinutes)).onChange(async (value) => {
          const minutes = Number.parseInt(value, 10);
          this.plugin.config.syncIntervalMinutes = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(containerEl)
      .setName("启用 EPUB 离线缓存")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.config.cacheEnabled).onChange(async (value) => {
          this.plugin.config.cacheEnabled = value;
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(containerEl)
      .setName("EPUB 缓存上限（MB）")
      .addText((text) =>
        text.setValue(String(this.plugin.config.cacheLimitMb)).onChange(async (value) => {
          const limit = Number.parseInt(value, 10);
          this.plugin.config.cacheLimitMb = Number.isFinite(limit) ? Math.max(32, limit) : 512;
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(containerEl).setName("维护").addButton((button) =>
      button.setButtonText("清空离线队列").setWarning().onClick(async () => {
        await this.plugin.offline.clear();
        new Notice("BookOrbit 离线队列和缓存快照已清空。");
      }),
    );
    containerEl.createEl("h3", { text: "许可与归属" });
    containerEl.createEl("p", {
      text: "本插件整体采用 AGPL-3.0-only。阅读器资源直接复用固定版本 BookOrbit 3.13.0 / c79c0a58346e229905ce894886e9cfe1333302fc，保留 Powered by BookOrbit、修改版声明和源码入口。",
    });
  }
}

