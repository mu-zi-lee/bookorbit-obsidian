import type { App } from "obsidian";
import { beforeEach, describe, expect, it } from "vitest";
import { MarkdownSyncService } from "../src/markdown";
import { DEFAULT_CONFIG, type BookOrbitAnnotation, type BookOrbitBook } from "../src/types";
import { TFile } from "./obsidian-mock";

class MemoryVault {
  readonly files = new Map<string, { file: TFile; text: string }>();
  private readonly folders = new Set<string>();

  getAbstractFileByPath(path: string): TFile | null {
    return this.files.get(path)?.file ?? null;
  }

  async read(file: TFile): Promise<string> {
    const record = this.files.get(file.path);
    if (!record) throw new Error(`Missing file ${file.path}`);
    return record.text;
  }

  async create(path: string, text: string): Promise<TFile> {
    if (this.files.has(path)) throw new Error(`File exists ${path}`);
    const file = new TFile(path);
    this.files.set(path, { file, text });
    return file;
  }

  async modify(file: TFile, text: string): Promise<void> {
    const record = this.files.get(file.path);
    if (!record) throw new Error(`Missing file ${file.path}`);
    record.text = text;
  }

  async rename(file: TFile, path: string): Promise<void> {
    const record = this.files.get(file.path);
    if (!record) throw new Error(`Missing file ${file.path}`);
    if (this.files.has(path)) throw new Error(`File exists ${path}`);
    this.files.delete(file.path);
    file.path = path;
    this.files.set(path, record);
  }

  async createFolder(path: string): Promise<void> {
    if (this.folders.has(path)) throw new Error("Folder already exists.");
    this.folders.add(path);
  }

  getFiles(): TFile[] {
    return [...this.files.values()].map((record) => record.file);
  }

  async delete(file: TFile): Promise<void> {
    this.files.delete(file.path);
  }
}

const sampleBook: BookOrbitBook = {
  id: 42,
  title: "示例书",
  authors: ["示例作者"],
  status: { value: "reading" } as unknown as string,
  readStatus: null,
  rating: null,
  readingProgress: 42,
  files: [{ id: 77, format: "epub", role: "primary" }],
};

const sampleAnnotation: BookOrbitAnnotation = {
  id: 9001,
  bookId: 42,
  cfi: "epubcfi(/6/10!/4/2/6)",
  jumpFileId: 77,
  text: "这是一条测试划线。",
  color: "#FACC15",
  style: "highlight",
  note: "测试批注",
  chapterTitle: "第三章",
  highlightedAt: "2026-12-29T10:00:00.000Z",
  createdAt: "2026-12-29T10:00:00.000Z",
};

describe("Markdown sync", () => {
  let vault: MemoryVault;
  let app: App;

  beforeEach(() => {
    vault = new MemoryVault();
    app = { vault } as unknown as App;
  });

  it("uses title-only filenames and writes highlights even when status is an object", async () => {
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    await service.syncBook(sampleBook, [sampleAnnotation]);

    const note = vault.files.get("读书/示例书.md");
    expect(note).toBeDefined();
    expect(note?.text).toContain('status_raw: "reading"');
    expect(note?.text).toContain("### 第三章");
    expect(note?.text).toContain("> [!bookorbit-yellow]");
    expect(note?.text).toContain("> 这是一条测试划线。");
    expect(note?.text).toContain("> > [!bookorbit-note] 批注");
    expect(note?.text).toContain("> > 测试批注");
    expect(note?.text).toContain("[!bookorbit-note]");
    expect(note?.text).toContain("· 2026-12-29 ^bo-9001");
    expect(note?.text).toContain("^bo-9001");
  });

  it("renames a matching legacy title-author note and preserves the user's text", async () => {
    const legacy = new TFile("读书/示例书 - 示例作者.md");
    vault.files.set(legacy.path, {
      file: legacy,
      text: `---\ntitle: "示例书"\nbookorbit_id: 42\ncustom_field: keep\n---\n\n## 我的笔记\n\n我的感想保留。\n\n${"<!-- bookorbit:highlights:start -->"}\n${"<!-- bookorbit:highlights:end -->"}\n`,
    });
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    await service.syncBook(sampleBook, [sampleAnnotation]);

    expect(vault.files.has("读书/示例书 - 示例作者.md")).toBe(false);
    const renamed = vault.files.get("读书/示例书.md");
    expect(renamed?.text).toContain("我的感想保留。");
    expect(renamed?.text).toContain("custom_field: keep");
    expect(renamed?.text).toContain("^bo-9001");
  });

  it("adds a short book ID when another book already uses the title", async () => {
    await vault.create("读书/示例书.md", "---\nbookorbit_id: 7\n---\n");
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    await service.syncBook(sampleBook, [sampleAnnotation]);

    expect(vault.files.has("读书/示例书 - 42.md")).toBe(true);
    expect((await vault.read(vault.files.get("读书/示例书.md")!.file))).toContain("bookorbit_id: 7");
  });

  it("removes the visible encoded payload and preserves a highlight missing from BookOrbit", async () => {
    const legacy = new TFile("读书/示例书.md");
    const payload = encodeURIComponent(JSON.stringify(sampleAnnotation));
    vault.files.set(legacy.path, {
      file: legacy,
      text: `---\ntitle: "示例书"\nbookorbit_id: 42\n---\n\n${"<!-- bookorbit:highlights:start -->"}\n### 第三章\n> 这是一条测试划线。\n> — [原文位置](https://bookorbit.example/read/42/77?format=epub&cfi=epubcfi%28%2F6%2F10%21%2F4%2F2%2F6%29) · 2026-12-29\n\n测试批注\n\n<!-- bo-data:${payload} -->\n^bo-9001\n\n${"<!-- bookorbit:highlights:end -->"}\n`,
    });
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    await service.syncBook(sampleBook, []);

    const text = await vault.read(legacy);
    expect(text).toContain("> 这是一条测试划线。");
    expect(text).toContain("测试批注");
    expect(text).toContain("^bo-9001");
    expect(text).not.toContain("bo-data:");
  });

  it("keeps real tags, removes author values accidentally copied into tags, and preserves custom frontmatter", async () => {
    const taggedBook = { ...sampleBook, tags: ["科幻", "商业/增长"] };
    const legacy = new TFile("读书/示例书.md");
    vault.files.set(legacy.path, {
      file: legacy,
      text: `---\ntitle: "示例书"\nbookorbit_id: 42\nauthor:\n  - "示例作者"\ntags:\n  - "读书"\n  - "示例作者"\n  - "用户喜欢"\ncustom:\n  nested: 保留\n---\n\n<!-- bookorbit:highlights:start -->\n<!-- bookorbit:highlights:end -->\n`,
    });
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    await service.syncBook(taggedBook, []);

    const text = await vault.read(legacy);
    expect(text).toContain('tags:\n  - "读书"\n  - "科幻"\n  - "商业/增长"\n  - "用户喜欢"');
    const tags = text.match(/^tags:\n((?:[ \t]+.*\n)*)/m)?.[1] ?? "";
    expect(tags).not.toContain('"示例作者"');
    expect(tags).toContain('"商业/增长"');
    expect(text).toContain("custom:\n  nested: 保留");
  });

  it("does not fetch or write books from an excluded library", async () => {
    const excludedBook = { ...sampleBook, id: 90, title: "小说书", libraryId: 9, libraryIds: [9] };
    const includedBook = { ...sampleBook, libraryId: 7, libraryIds: [7] };
    const fetched: number[] = [];
    const api = {
      allBooks: async () => [excludedBook, includedBook],
      annotations: async (bookId: number) => {
        fetched.push(bookId);
        return [];
      },
    };
    const service = new MarkdownSyncService({
      app,
      api: api as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all", excludedLibraryIds: [9] },
    });

    const report = await service.sync();

    expect(fetched).toEqual([42]);
    expect(report.booksExcluded).toBe(1);
    expect(vault.files.has("读书/小说书.md")).toBe(false);
    expect(vault.files.has("读书/示例书.md")).toBe(true);
  });

  it("creates an incremental backup only before changing an existing note", async () => {
    const existing = new TFile("读书/示例书.md");
    vault.files.set(existing.path, {
      file: existing,
      text: `---\ntitle: "示例书"\nbookorbit_id: 42\n---\n\n我的感想。\n`,
    });
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all", backupRetention: 3 },
    });

    await service.syncBook(sampleBook, [sampleAnnotation]);

    const backups = [...vault.files.keys()].filter((path) => path.startsWith("读书/.bookorbit-backups/42/"));
    expect(backups).toHaveLength(1);
    expect(await vault.read(vault.files.get(backups[0]!)!.file)).toContain("我的感想。");
  });

  it("does not fail when parallel books create the same backup parent folders", async () => {
    const books = [
      { ...sampleBook, id: 101, title: "第一本" },
      { ...sampleBook, id: 102, title: "第二本" },
      { ...sampleBook, id: 103, title: "第三本" },
    ];
    for (const book of books) {
      const file = new TFile(`读书/${book.title}.md`);
      vault.files.set(file.path, {
        file,
        text: `---\ntitle: "${book.title}"\nbookorbit_id: ${book.id}\n---\n\n旧内容\n`,
      });
    }
    const api = {
      allBooks: async () => books,
      annotations: async () => [sampleAnnotation],
    };
    const service = new MarkdownSyncService({
      app,
      api: api as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    const report = await service.sync();

    expect(report.failed).toHaveLength(0);
    expect(report.booksUpdated).toBe(3);
  });

  it("does not create a backup for trailing whitespace-only changes", async () => {
    const service = new MarkdownSyncService({
      app,
      api: null as never,
      config: { ...DEFAULT_CONFIG, syncFolder: "读书", syncScope: "all" },
    });

    await service.syncBook(sampleBook, []);
    const existing = vault.files.get("读书/示例书.md")!;
    await vault.modify(existing.file, `${existing.text}\n`);
    await service.syncBook(sampleBook, []);

    const backups = [...vault.files.keys()].filter((path) => path.startsWith("读书/.bookorbit-backups/42/"));
    expect(backups).toHaveLength(0);
  });
});
