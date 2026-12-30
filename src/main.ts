import { Modal, Notice, Plugin, PluginSettingTab, SecretComponent, Setting, type App } from "obsidian";
import { BookOrbitApi } from "./api";
import { MarkdownSyncService, showSyncReport } from "./markdown";
import { SecretStore } from "./secrets";
import { DEFAULT_CONFIG, type BookOrbitConfig, type BookOrbitLibrary } from "./types";
import "./styles.css";

export default class BookOrbitPlugin extends Plugin {
  config: BookOrbitConfig = DEFAULT_CONFIG;
  secrets!: SecretStore;
  private apiClient!: BookOrbitApi;
  private syncTimer: number | null = null;

  get api(): BookOrbitApi {
    return this.apiClient;
  }

  async onload(): Promise<void> {
    const stored = await this.loadData() as Partial<BookOrbitConfig> | null;
    this.config = {
      ...DEFAULT_CONFIG,
      ...stored,
      excludedLibraryIds: Array.isArray(stored?.excludedLibraryIds)
        ? stored.excludedLibraryIds.filter((id): id is number => Number.isInteger(id))
        : [],
    };
    this.secrets = new SecretStore(this.app);
    this.apiClient = new BookOrbitApi(this.config, async () => this.secrets.get(this.config.apiKeySecretName));

    this.addSettingTab(new BookOrbitSettingTab(this.app, this));
    this.addCommand({
      id: "sync-highlights",
      name: "BookOrbit Sync: 同步划线",
      callback: () => void this.syncHighlights(),
    });
    this.addCommand({
      id: "open-bookorbit",
      name: "BookOrbit Sync: 打开 BookOrbit",
      callback: () => this.openBookOrbit(),
    });
    this.addRibbonIcon("refresh-cw", "同步 BookOrbit 划线", () => void this.syncHighlights());
    this.app.workspace.onLayoutReady(() => {
      if (this.config.autoSyncOnStartup) void this.syncHighlights();
      this.configureSyncTimer();
    });
  }

  onunload(): void {
    if (this.syncTimer !== null) window.clearInterval(this.syncTimer);
  }

  async saveConfig(config: BookOrbitConfig): Promise<void> {
    this.config = {
      ...config,
      excludedLibraryIds: [...new Set(config.excludedLibraryIds ?? [])].filter(Number.isInteger),
    };
    await this.saveData(this.config);
    this.configureSyncTimer();
  }

  openBookOrbit(): void {
    if (!this.api.baseUrl) {
      new Notice("请先在 BookOrbit Sync 设置中填写服务器地址。");
      return;
    }
    window.open(this.api.baseUrl, "_blank", "noopener,noreferrer");
  }

  async syncHighlights(): Promise<void> {
    const sync = new MarkdownSyncService({
      app: this.app,
      api: this.apiClient,
      config: this.config,
      onProgress: (current, total) => {
        if (total > 0 && current % 25 === 0) new Notice(`BookOrbit Sync 正在同步 ${current}/${total}…`, 2000);
      },
    });
    showSyncReport(await sync.sync());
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
  constructor(app: App, private readonly plugin: BookOrbitPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("bookorbit-settings");

    const hero = containerEl.createDiv({ cls: "bookorbit-settings-hero" });
    hero.createEl("div", { cls: "bookorbit-settings-eyebrow", text: "BOOKORBIT SYNC" });
    hero.createEl("h2", { text: "同步设置" });
    hero.createEl("p", { text: "把 BookOrbit 的书籍、划线和批注同步到 Obsidian。" });
    const heroMeta = hero.createDiv({ cls: "bookorbit-settings-meta" });
    heroMeta.createSpan({ text: "单向同步" });
    heroMeta.createSpan({ text: "阅读和划线在 BookOrbit 完成" });

    const connectionSection = createSettingsSection(containerEl, "连接 BookOrbit", "连接服务端后即可开始同步。");
    const connectionCard = connectionSection.createDiv({ cls: "bookorbit-settings-card" });
    new Setting(connectionCard)
      .setName("服务器地址")
      .setDesc("BookOrbit 网页地址")
      .addText((text) =>
        text.setPlaceholder("https://bookorbit.example.com")
          .setValue(this.plugin.config.serverUrl)
          .onChange(async (value) => {
            this.plugin.config.serverUrl = value.trim();
            await this.plugin.saveConfig(this.plugin.config);
          }),
      );

    const secretSetting = new Setting(connectionCard)
      .setName("API key")
      .setDesc("从 Obsidian 钥匙串选择，不写入插件配置。");
    if (!this.plugin.secrets.available) {
      secretSetting.controlEl.createSpan({ text: "当前 Obsidian 版本没有可用的钥匙串。" });
    } else {
      secretSetting.addComponent((container) =>
        new SecretComponent(this.app, container)
          .setValue(this.plugin.config.apiKeySecretName)
          .onChange(async (secretName) => {
            this.plugin.config.apiKeySecretName = secretName?.trim() || DEFAULT_CONFIG.apiKeySecretName;
            await this.plugin.saveConfig(this.plugin.config);
          }),
      );
    }

    new Setting(connectionCard)
      .setName("连接状态")
      .setDesc("检查版本和可访问的书籍数量")
      .addButton((button) =>
        button.setButtonText("测试连接").onClick(async () => {
          button.setDisabled(true);
          try {
            const [info, count] = await Promise.all([this.plugin.api.appInfo(), this.plugin.api.bookCount()]);
            const version = String(info.version ?? info.serverVersion ?? info.appVersion ?? "未知");
            new Notice(`已连接 BookOrbit ${version} · ${count} 本书`);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error), 10000);
          } finally {
            button.setDisabled(false);
          }
        }),
      )
      .addButton((button) => button.setButtonText("打开网页端").onClick(() => this.plugin.openBookOrbit()));

    const syncSection = createSettingsSection(containerEl, "笔记同步", "每本书一篇 Markdown 笔记，划线和批注由 BookOrbit 管理。");
    const syncCard = syncSection.createDiv({ cls: "bookorbit-settings-card" });
    new Setting(syncCard)
      .setName("笔记文件夹")
      .setDesc("默认保存到「读书」，文件名使用书名")
      .addText((text) =>
        text.setValue(this.plugin.config.syncFolder).onChange(async (value) => {
          this.plugin.config.syncFolder = value.trim() || "读书";
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(syncCard)
      .setName("同步范围")
      .setDesc("选择要同步的书籍")
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ all: "所有书籍", highlights: "有划线的书", reading: "有划线或在读" })
          .setValue(this.plugin.config.syncScope)
          .onChange(async (value) => {
            this.plugin.config.syncScope = value as BookOrbitConfig["syncScope"];
            await this.plugin.saveConfig(this.plugin.config);
          }),
      );

    new Setting(syncCard)
      .setName("排除书库")
      .setDesc(this.excludedLibrarySummary(true))
      .addButton((button) =>
        button.setButtonText("选择书库…").onClick(() => new LibraryExclusionModal(this.app, this.plugin).open()),
      );

    const protection = syncSection.createDiv({ cls: "bookorbit-settings-protection" });
    protection.createSpan({ cls: "bookorbit-settings-protection-icon", text: "✓" });
    protection.createDiv({
      text: "标记区外的感想、双链和正文不会被修改；划线标记区会按 BookOrbit 内容更新。",
    });

    const automaticSection = createSettingsSection(containerEl, "自动同步", "需要时开启即可，默认关闭定时同步。");
    const automaticCard = automaticSection.createDiv({ cls: "bookorbit-settings-card" });
    new Setting(automaticCard)
      .setName("启动时同步")
      .setDesc("打开 Obsidian 时自动同步")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.config.autoSyncOnStartup).onChange(async (value) => {
          this.plugin.config.autoSyncOnStartup = value;
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(automaticCard)
      .setName("定时同步间隔")
      .setDesc("分钟；填 0 关闭")
      .addText((text) =>
        text.setPlaceholder("0")
          .setValue(String(this.plugin.config.syncIntervalMinutes))
          .onChange(async (value) => {
            const minutes = Number.parseInt(value, 10);
            this.plugin.config.syncIntervalMinutes = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
            await this.plugin.saveConfig(this.plugin.config);
          }),
      );
    new Setting(automaticCard)
      .setName("增量备份")
      .setDesc("同步覆盖笔记前保存上一版本")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.config.incrementalBackup).onChange(async (value) => {
          this.plugin.config.incrementalBackup = value;
          await this.plugin.saveConfig(this.plugin.config);
        }),
      );
    new Setting(automaticCard)
      .setName("保留备份数量")
      .setDesc("每本书最多保留多少个版本")
      .addText((text) =>
        text.setPlaceholder("30")
          .setValue(String(this.plugin.config.backupRetention))
          .onChange(async (value) => {
            const retention = Number.parseInt(value, 10);
            this.plugin.config.backupRetention = Number.isFinite(retention) ? Math.max(1, retention) : 30;
            await this.plugin.saveConfig(this.plugin.config);
          }),
      );

    containerEl.createEl("div", {
      cls: "bookorbit-settings-footer",
      text: "BookOrbit Sync · 作者：木子不是木子狸",
    });
  }

  private excludedLibrarySummary(compact = false): string {
    const count = this.plugin.config.excludedLibraryIds.length;
    if (compact) return count ? `已排除 ${count} 个书库` : "暂未排除书库";
    return count ? `已排除 ${count} 个书库中的书籍；这些书不会创建或更新笔记。` : "未排除书库。可排除小说等不想同步的内容。";
  }
}

function createSettingsSection(containerEl: HTMLElement, title: string, description: string): HTMLElement {
  const section = containerEl.createDiv({ cls: "bookorbit-settings-section" });
  const heading = section.createDiv({ cls: "bookorbit-settings-section-heading" });
  heading.createEl("h3", { text: title });
  heading.createEl("p", { text: description });
  return section;
}

class LibraryExclusionModal extends Modal {
  constructor(app: App, private readonly plugin: BookOrbitPlugin) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.createEl("h2", { text: "排除书库" });
    this.contentEl.createEl("p", { text: "勾选后，该书库中的书不会同步到 Obsidian。若一本书同时属于多个书库，只要有一个未排除书库，就仍会同步。" });
    const list = this.contentEl.createDiv({ cls: "bookorbit-library-exclusion-list" });
    list.createEl("p", { text: "正在读取可访问书库…" });
    void this.renderLibraries(list);
  }

  private async renderLibraries(list: HTMLElement): Promise<void> {
    try {
      const libraries = await this.plugin.api.libraries();
      list.empty();
      if (!libraries.length) {
        list.createEl("p", { text: "当前 API key 没有可访问的书库。" });
        return;
      }
      for (const library of libraries) this.renderLibrary(list, library);
      new Setting(list).addButton((button) =>
        button.setButtonText("全部取消排除").onClick(async () => {
          await this.plugin.saveConfig({ ...this.plugin.config, excludedLibraryIds: [] });
          this.close();
          new LibraryExclusionModal(this.app, this.plugin).open();
        }),
      );
    } catch (error) {
      list.empty();
      list.createEl("p", { text: error instanceof Error ? error.message : String(error) });
      new Setting(list).addButton((button) =>
        button.setButtonText("重试").onClick(() => {
          list.empty();
          list.createEl("p", { text: "正在读取可访问书库…" });
          void this.renderLibraries(list);
        }),
      );
    }
  }

  private renderLibrary(list: HTMLElement, library: BookOrbitLibrary): void {
    const excluded = this.plugin.config.excludedLibraryIds.includes(library.id);
    new Setting(list)
      .setName(library.name)
      .setDesc(`书库 ID ${library.id}`)
      .addToggle((toggle) =>
        toggle.setValue(excluded).onChange(async (value) => {
          const ids = new Set(this.plugin.config.excludedLibraryIds);
          if (value) ids.add(library.id);
          else ids.delete(library.id);
          await this.plugin.saveConfig({ ...this.plugin.config, excludedLibraryIds: [...ids] });
        }),
      );
  }
}
