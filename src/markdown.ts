import { App, normalizePath, Notice, TFile } from "obsidian";
import type { BookOrbitAnnotation, BookOrbitBook, BookOrbitConfig, SyncReport } from "./types";
import { BookOrbitApi } from "./api";
import { cleanFileName, shortId, toIsoDate, yamlScalar } from "./utils";

export const HIGHLIGHTS_START = "<!-- bookorbit:highlights:start -->";
export const HIGHLIGHTS_END = "<!-- bookorbit:highlights:end -->";

const MANAGED_FRONTMATTER = new Set([
  "title",
  "author",
  "cover",
  "isbn",
  "bookorbit_id",
  "bookorbit_url",
  "status",
  "status_raw",
  "progress",
  "rating",
  "format",
  "last_read",
  "highlight_count",
  "tags",
]);

export interface MarkdownSyncOptions {
  app: App;
  api: BookOrbitApi;
  config: BookOrbitConfig;
  notify?: (message: string) => void;
  onProgress?: (current: number, total: number) => void;
}

export class MarkdownSyncService {
  private readonly folderCreationPromises = new Map<string, Promise<void>>();

  constructor(private readonly options: MarkdownSyncOptions) {}

  async sync(): Promise<SyncReport> {
    const startedAt = new Date().toISOString();
    const report: SyncReport = {
      startedAt,
      finishedAt: startedAt,
      booksCreated: 0,
      booksUpdated: 0,
      highlightsAdded: 0,
      highlightsUpdated: 0,
      highlightsRemoved: 0,
      remoteMissing: 0,
      booksExcluded: 0,
      queued: 0,
      backupsCreated: 0,
      annotationsFetched: 0,
      failed: [],
      warnings: [],
    };

    try {
      await this.ensureFolder(this.options.config.syncFolder);
      const books = await this.options.api.allBooks((page, total) => this.options.onProgress?.(Math.min(page * 100, total), total));
      const excludedLibraries = new Set(this.options.config.excludedLibraryIds ?? []);
      let current = 0;
      for (let offset = 0; offset < books.length; offset += 8) {
        const batch = books.slice(offset, offset + 8);
        await Promise.all(
          batch.map(async (book) => {
            current += 1;
            this.options.onProgress?.(current, books.length);
            const libraryIds = book.libraryIds ?? (book.libraryId === undefined ? [] : [book.libraryId]);
            if (libraryIds.length > 0 && libraryIds.every((id) => excludedLibraries.has(id))) {
              report.booksExcluded += 1;
              return;
            }
            try {
              const annotations = await this.options.api.annotations(book.id);
              report.annotationsFetched += annotations.length;
              if (!this.shouldSyncBook(book, annotations)) return;
              const result = await this.writeBook(book, annotations);
              if (result.created) report.booksCreated += 1;
              else if (result.changed) report.booksUpdated += 1;
              report.highlightsAdded += result.added;
              report.highlightsUpdated += result.updated;
              report.remoteMissing += result.remoteMissing;
              if (result.backupCreated) report.backupsCreated += 1;
              if (result.rebuilt) report.warnings.push(`${book.title ?? `书籍 ${book.id}`} 的划线标记区已重建。`);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              report.failed.push({ bookId: book.id, bookTitle: book.title ?? undefined, message });
            }
          }),
        );
      }
    } catch (error) {
      report.failed.push({ message: error instanceof Error ? error.message : String(error) });
    }
    report.finishedAt = new Date().toISOString();
    this.options.notify?.(
      `BookOrbit 同步完成：${report.booksCreated} 本新书，${report.highlightsAdded} 条新增划线，${report.failed.length} 项失败。`,
    );
    return report;
  }

  async syncBook(book: BookOrbitBook, annotations: BookOrbitAnnotation[]): Promise<void> {
    await this.ensureFolder(this.options.config.syncFolder);
    await this.writeBook(book, annotations);
  }

  private shouldSyncBook(book: BookOrbitBook, annotations: BookOrbitAnnotation[]): boolean {
    if (this.options.config.syncScope === "all") return true;
    if (annotations.length > 0) return true;
    if (this.options.config.syncScope === "reading") {
      const status = normalizeStatus(book.readStatus ?? book.status).toLowerCase();
      return ["reading", "in-progress", "currently-reading", "在读"].includes(status) || Number(book.readingProgress ?? 0) > 0;
    }
    return false;
  }

  private async writeBook(book: BookOrbitBook, annotations: BookOrbitAnnotation[]): Promise<{
    created: boolean;
    changed: boolean;
    added: number;
    updated: number;
    remoteMissing: number;
    rebuilt: boolean;
    backupCreated: boolean;
  }> {
    const path = await resolveBookNotePath(this.options.app, this.options.config.syncFolder, book);
    const existing = this.options.app.vault.getAbstractFileByPath(path);
    const currentText = existing instanceof TFile ? await this.options.app.vault.read(existing) : "";
    const parsed = parseNote(currentText);
    const localIds = new Set(parsed.highlightIds);
    const remoteIds = new Set(annotations.map((annotation) => String(annotation.id)));
    const missing = parsed.highlightIds.filter((id) => !remoteIds.has(id));
    const preservedBlocks = parsed.localBlocks.filter((block) => missing.includes(block.id));
    const annotationBlock = renderHighlightBlock(annotations, this.options.config.serverUrl, book.id, preservedBlocks);
    const body = replaceHighlightBlock(parsed.body, annotationBlock);
    const frontmatter = updateFrontmatter(
      parsed.frontmatter,
      buildFrontmatter(book, this.options.config.serverUrl, annotations.length),
      book.authors ?? [],
    );
    const nextText = `${frontmatter}\n${body.trimStart()}\n`;
    const changed = nextText !== currentText;
    const materiallyChanged = normalizeDocumentForBackup(currentText) !== normalizeDocumentForBackup(nextText);

    let backupCreated = false;
    if (changed) {
      if (existing instanceof TFile) {
        if (currentText && materiallyChanged && this.options.config.incrementalBackup) {
          await this.createBackup(book, currentText);
          backupCreated = true;
        }
        await this.options.app.vault.modify(existing, nextText);
      } else {
        await this.options.app.vault.create(path, nextText);
      }
    }

    const added = annotations.filter((annotation) => !localIds.has(String(annotation.id))).length;
    const localBlocks = new Map(parsed.localBlocks.map((block) => [block.id, block.markdown]));
    const updated = annotations.filter((annotation) => {
      const local = localBlocks.get(String(annotation.id));
      if (local === undefined) return false;
      return normalizeMarkdownBlock(local) !== normalizeMarkdownBlock(annotationCallout(annotation, this.options.config.serverUrl, book.id));
    }).length;
    return {
      created: !(existing instanceof TFile),
      changed,
      added,
      updated,
      remoteMissing: missing.length,
      rebuilt: !parsed.hasMarkers && currentText.length > 0,
      backupCreated,
    };
  }

  private async createBackup(book: BookOrbitBook, text: string): Promise<void> {
    const folder = normalizePath(`${this.options.config.syncFolder}/.bookorbit-backups/${book.id}`);
    await this.ensureFolder(folder);
    const title = cleanFileName(book.title?.trim() || `书籍-${book.id}`);
    const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.(\d{3})Z$/, "-$1Z");
    const basePath = normalizePath(`${folder}/${title}-${timestamp}.md`);
    let path = basePath;
    let suffix = 2;
    while (this.options.app.vault.getAbstractFileByPath(path)) {
      path = normalizePath(`${folder}/${title}-${timestamp}-${suffix}.md`);
      suffix += 1;
    }
    await this.options.app.vault.create(path, text);
    await this.pruneBackups(folder);
  }

  private async pruneBackups(folder: string): Promise<void> {
    const retention = Math.max(1, Math.floor(this.options.config.backupRetention || 30));
    const vault = this.options.app.vault as unknown as {
      getFiles?: () => TFile[];
      delete?: (file: TFile) => Promise<void>;
    };
    if (!vault.getFiles || !vault.delete) return;
    const files = vault.getFiles()
      .filter((file) => file.path.startsWith(`${folder}/`) && file.path.endsWith(".md"))
      .sort((a, b) => b.path.localeCompare(a.path));
    for (const file of files.slice(retention)) await vault.delete(file);
  }

  private async ensureFolder(folder: string): Promise<void> {
    const clean = normalizePath(folder).replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    const parts = clean.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      await this.ensureSingleFolder(current);
    }
  }

  private async ensureSingleFolder(path: string): Promise<void> {
    if (this.options.app.vault.getAbstractFileByPath(path)) return;
    const pending = this.folderCreationPromises.get(path);
    if (pending) {
      await pending;
      return;
    }

    const creation = (async () => {
      if (this.options.app.vault.getAbstractFileByPath(path)) return;
      try {
        await this.options.app.vault.createFolder(path);
      } catch (error) {
        // Multiple book writes can reach the same backup directory together.
        // Obsidian may report "Folder already exists" before its index makes
        // the new folder visible through getAbstractFileByPath().
        if (isAlreadyExistsError(error)) return;
        throw error;
      }
    })();
    this.folderCreationPromises.set(path, creation);
    try {
      await creation;
    } finally {
      if (this.folderCreationPromises.get(path) === creation) {
        this.folderCreationPromises.delete(path);
      }
    }
  }

}

function isAlreadyExistsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:folder|file|directory)\s+already\s+exists/i.test(message)
    || /已存在/.test(message);
}

function normalizeDocumentForBackup(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+(?=\n)/g, "")
    .replace(/\n+$/g, "\n");
}

export async function resolveBookNotePath(app: App, folder: string, book: BookOrbitBook): Promise<string> {
  const title = book.title?.trim() || `BookOrbit 书籍 ${book.id}`;
  const author = Array.isArray(book.authors) ? book.authors.filter((value) => typeof value === "string" && value.trim()).join(", ") : "";
  const safeTitle = cleanFileName(title);
  const base = normalizePath(`${folder}/${safeTitle}.md`);
  const existing = app.vault.getAbstractFileByPath(base);
  const legacyPath = normalizePath(`${folder}/${cleanFileName(`${title} - ${author || "未知作者"}`)}.md`);
  const legacyFile = app.vault.getAbstractFileByPath(legacyPath);
  const legacyMatches = legacyPath !== base && legacyFile instanceof TFile
    ? await noteBelongsToBook(app, legacyFile, book.id)
    : false;

  if (!(existing instanceof TFile)) {
    if (legacyMatches && legacyFile instanceof TFile) await app.vault.rename(legacyFile, base);
    return base;
  }
  if (await noteBelongsToBook(app, existing, book.id)) return base;

  const suffixes = [shortId(book.id), String(book.id), ...Array.from({ length: 20 }, (_, index) => `${book.id}-${index + 2}`)];
  for (const suffix of suffixes) {
    const path = normalizePath(`${folder}/${safeTitle} - ${suffix}.md`);
    const file = app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      if (await noteBelongsToBook(app, file, book.id)) return path;
      continue;
    }
    if (legacyMatches && legacyFile instanceof TFile) await app.vault.rename(legacyFile, path);
    return path;
  }
  throw new Error(`无法为书籍 ${book.id} 找到不冲突的笔记文件名。`);
}

async function noteBelongsToBook(app: App, file: TFile, bookId: number): Promise<boolean> {
  const text = await app.vault.read(file);
  const idMatch = text.match(/^bookorbit_id:\s*["']?(\d+)/m);
  return idMatch?.[1] === String(bookId);
}

function normalizeStatus(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (!value || typeof value !== "object") return "";
  const status = value as Record<string, unknown>;
  for (const key of ["value", "status", "readStatus", "code", "name", "label"]) {
    const candidate = status[key];
    if (typeof candidate === "string" || typeof candidate === "number") return String(candidate);
  }
  return "";
}

function parseNote(text: string): {
  frontmatter: string;
  body: string;
  highlightIds: string[];
  localBlocks: { id: string; chapter: string; markdown: string }[];
  hasMarkers: boolean;
} {
  let frontmatter = "";
  let body = text;
  if (text.startsWith("---")) {
    const end = text.indexOf("\n---", 3);
    if (end >= 0) {
      frontmatter = text.slice(0, end + 4);
      body = text.slice(end + 4).replace(/^\s*\n/, "");
    }
  }
  const start = body.indexOf(HIGHLIGHTS_START);
  const end = body.indexOf(HIGHLIGHTS_END, start + HIGHLIGHTS_START.length);
  const managed = start >= 0 && end >= 0 ? body.slice(start, end + HIGHLIGHTS_END.length) : "";
  const anchors = [...managed.matchAll(/\^bo-([a-zA-Z0-9_-]+)/g)];
  const highlightIds = anchors.map((match) => match[1]!);
  let cursor = HIGHLIGHTS_START.length;
  const localBlocks = anchors.map((match) => {
    const anchorStart = match.index ?? cursor;
    const raw = managed.slice(cursor, anchorStart + match[0].length)
      .replace(/<!-- bo-data:[\s\S]*?-->\s*/g, "")
      .trim();
    const headings = [...raw.matchAll(/^###\s+(.+)$/gm)];
    const chapter = headings.at(-1)?.[1]?.trim() || "未分章节";
    const markdown = raw.replace(/^###\s+.+$/gm, "").trim();
    cursor = anchorStart + match[0].length;
    return { id: match[1]!, chapter, markdown };
  });
  return { frontmatter, body, highlightIds, localBlocks, hasMarkers: start >= 0 && end >= 0 };
}

function buildFrontmatter(book: BookOrbitBook, serverUrl: string, highlightCount: number): string {
  const authors = Array.isArray(book.authors) && book.authors.length
    ? book.authors.filter((author): author is string => typeof author === "string" && author.trim().length > 0)
    : ["未知作者"];
  const format = book.files?.find((file) => file.role === "primary")?.format ?? book.files?.[0]?.format ?? "epub";
  const statusRaw = normalizeStatus(book.readStatus ?? book.status);
  const status = mapStatus(statusRaw);
  const lines = [
    "---",
    `title: ${yamlScalar(book.title ?? "")}`,
    "author:",
    ...authors.map((author) => `  - ${yamlScalar(author)}`),
    `cover: ${yamlScalar(`${serverUrl.replace(/\/+$/, "")}/api/v1/books/${book.id}/cover`)}`,
    `isbn: ${yamlScalar(book.isbn13 ?? "")}`,
    `bookorbit_id: ${book.id}`,
    `bookorbit_url: ${yamlScalar(`${serverUrl.replace(/\/+$/, "")}/read/${book.id}/${book.files?.[0]?.id ?? ""}?format=${format}`)}`,
    `status: ${yamlScalar(status)}`,
    `status_raw: ${yamlScalar(statusRaw)}`,
    `progress: ${Math.round(Number(book.readingProgress ?? 0))}`,
    ...(book.rating != null ? [`rating: ${yamlScalar(book.ratingExact ?? book.rating)}`] : []),
    `format: ${yamlScalar(format)}`,
    `last_read: ${yamlScalar(toIsoDate(book.lastReadAt ?? book.updatedAt))}`,
    `highlight_count: ${highlightCount}`,
    "tags:",
    ...[...new Set(["读书", ...(book.tags ?? []).map(sanitizeTag).filter(Boolean)])].map((tag) => `  - ${yamlScalar(tag)}`),
    "---",
  ];
  return lines.join("\n");
}

function mapStatus(status: unknown): string {
  const normalized = normalizeStatus(status).toLowerCase();
  if (["read", "completed", "finished", "读完"].includes(normalized)) return "读完";
  if (["reading", "in-progress", "currently-reading", "在读"].includes(normalized)) return "在读";
  if (["dropped", "abandoned", "弃读"].includes(normalized)) return "弃读";
  return "想读";
}

function updateFrontmatter(existing: string, managed: string, authors: string[]): string {
  if (!existing) return managed;
  const existingLines = existing.split("\n");
  const managedLines = managed.split("\n");
  const unknown: string[] = [];
  const customTags: string[] = [];
  let block: string[] = [];
  const flush = () => {
    if (!block.length) return;
    const key = block[0]?.match(/^([A-Za-z0-9_-]+):/)?.[1];
    if (key === "tags") customTags.push(...parseTagBlock(block));
    else if (key && !MANAGED_FRONTMATTER.has(key)) unknown.push(...block);
    block = [];
  };
  for (let index = 1; index < existingLines.length - 1; index += 1) {
    const line = existingLines[index] ?? "";
    if (line.trim() && !/^\s/.test(line)) flush();
    if (line.trim() || block.length) block.push(line);
  }
  flush();
  const tagIndex = managedLines.findIndex((line) => line === "tags:");
  if (tagIndex >= 0) {
    const insertAt = managedLines.findIndex((line, index) => index > tagIndex && line === "---");
    const authorTags = new Set(authors.map(sanitizeTag).filter(Boolean));
    const managedTags = managedLines.slice(tagIndex + 1, insertAt)
      .map((line) => line.replace(/^\s+-\s+/, "").replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    const uniqueTags = [...new Set([...managedTags, ...customTags.map(sanitizeTag).filter((tag) => tag && !authorTags.has(tag))])];
    managedLines.splice(tagIndex + 1, Math.max(0, insertAt - tagIndex - 1), ...uniqueTags.map((tag) => `  - ${yamlScalar(tag)}`));
  }
  const insertAt = managedLines.length - 1;
  managedLines.splice(insertAt, 0, ...unknown.filter((line) => line.trim() !== ""));
  return managedLines.join("\n");
}

function parseTagBlock(block: string[]): string[] {
  const first = block[0] ?? "";
  const inline = first.replace(/^tags:\s*/, "").trim();
  if (inline.startsWith("[") && inline.endsWith("]")) {
    return inline.slice(1, -1).split(",").map(unquoteTag).filter(Boolean);
  }
  const values = block.slice(1).map((line) => line.match(/^\s+-\s+(.+)$/)?.[1]).filter((value): value is string => Boolean(value));
  if (values.length) return values.map(unquoteTag).filter(Boolean);
  return inline ? [unquoteTag(inline)].filter(Boolean) : [];
}

function unquoteTag(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "");
}

function sanitizeTag(value: string): string {
  return value.trim().replace(/^#+/, "").replace(/\s+/g, "-").replace(/[\\#^|]/g, "").replace(/-+/g, "-");
}

function replaceHighlightBlock(body: string, managed: string): string {
  const start = body.indexOf(HIGHLIGHTS_START);
  const end = body.indexOf(HIGHLIGHTS_END, start + HIGHLIGHTS_START.length);
  if (start >= 0 && end >= 0) {
    return `${body.slice(0, start)}${managed}${body.slice(end + HIGHLIGHTS_END.length)}`;
  }
  const separator = body.trimEnd() ? "\n\n" : "";
  return `${body.trimEnd()}${separator}${managed}\n`;
}

function renderHighlightBlock(
  annotations: BookOrbitAnnotation[],
  serverUrl: string,
  bookId: number,
  preservedBlocks: { id: string; chapter: string; markdown: string }[],
): string {
  const groups = new Map<string, BookOrbitAnnotation[]>();
  for (const annotation of annotations) {
    const key = annotation.chapterTitle?.trim() || "未分章节";
    const group = groups.get(key) ?? [];
    group.push(annotation);
    groups.set(key, group);
  }
  const lines = [HIGHLIGHTS_START];
  for (const [chapter, items] of groups) {
    lines.push(`### ${chapter}`);
    for (const annotation of items.sort((a, b) => Date.parse(a.highlightedAt) - Date.parse(b.highlightedAt))) {
      lines.push(annotationCallout(annotation, serverUrl, bookId));
    }
  }
  const preservedByChapter = new Map<string, string[]>();
  for (const block of preservedBlocks) {
    const group = preservedByChapter.get(block.chapter) ?? [];
    group.push(block.markdown.replace(/<!-- bo-data:[\s\S]*?-->\s*/g, "").trim());
    preservedByChapter.set(block.chapter, group);
  }
  for (const [chapter, blocks] of preservedByChapter) {
    lines.push(`### ${chapter}`);
    lines.push(...blocks);
  }
  lines.push(HIGHLIGHTS_END);
  return lines.join("\n");
}

/**
 * Render one annotation as an Obsidian callout. The callout type includes a
 * normalized color name so the plugin stylesheet can keep BookOrbit's
 * highlight colors while still working with themes that support custom
 * callouts. The stable block ID stays on the metadata line inside the
 * callout so links target the complete highlight.
 */
function annotationCallout(annotation: BookOrbitAnnotation, serverUrl: string, bookId: number): string {
  const cfi = annotation.cfi ? `?format=epub&cfi=${encodeURIComponent(annotation.cfi)}` : "";
  const fileId = annotation.jumpFileId ? `/${annotation.jumpFileId}` : "";
  const url = `${serverUrl.replace(/\/+$/, "")}/read/${bookId}${fileId}${cfi}`;
  const time = toIsoDate(annotation.highlightedAt) ?? annotation.highlightedAt;
  const type = calloutTypeForColor(annotation.color);
  const lines = [`> [!${type}]`];
  for (const line of annotation.text.split(/\r?\n/)) lines.push(`> ${line}`);
  lines.push(`> — [原文位置](${url}) · ${time} ^bo-${annotation.id}`);
  if (annotation.note?.trim()) {
    lines.push(">");
    lines.push("> > [!bookorbit-note] 批注");
    for (const line of annotation.note.trim().split(/\r?\n/)) lines.push(`> > ${line}`);
  }
  lines.push("");
  return lines.join("\n");
}

function normalizeMarkdownBlock(value: string): string {
  return value.replace(/\r\n/g, "\n").trim();
}

function calloutTypeForColor(color: string | null | undefined): string {
  const value = String(color ?? "").trim().toLowerCase();
  if (value.includes("yellow") || value.includes("gold") || isNearColor(value, 250, 204, 21)) return "bookorbit-yellow";
  if (value.includes("green") || value.includes("lime") || isNearColor(value, 132, 204, 22)) return "bookorbit-green";
  if (value.includes("blue") || value.includes("cyan") || isNearColor(value, 56, 189, 248)) return "bookorbit-blue";
  if (value.includes("purple") || value.includes("violet") || isNearColor(value, 168, 85, 247)) return "bookorbit-purple";
  if (value.includes("red") || value.includes("pink") || isNearColor(value, 248, 113, 113)) return "bookorbit-red";
  if (value.includes("orange") || value.includes("amber") || isNearColor(value, 251, 146, 60)) return "bookorbit-orange";
  return "bookorbit-highlight";
}

function isNearColor(value: string, red: number, green: number, blue: number): boolean {
  const hex = value.match(/^#?([0-9a-f]{6})$/i)?.[1];
  if (!hex) return false;
  const actual = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  return Math.max(
    Math.abs(actual[0]! - red),
    Math.abs(actual[1]! - green),
    Math.abs(actual[2]! - blue),
  ) <= 48;
}

export function showSyncReport(report: SyncReport): void {
  const details = [
    `新增书籍 ${report.booksCreated}`,
    `新增划线 ${report.highlightsAdded}`,
    `更新划线 ${report.highlightsUpdated}`,
    `读取划线 ${report.annotationsFetched}`,
    `排除书籍 ${report.booksExcluded}`,
    `备份 ${report.backupsCreated}`,
    `远端消失 ${report.remoteMissing}`,
    `失败 ${report.failed.length}`,
  ].join(" · ");
  if (report.failed.length === 0) {
    new Notice(`BookOrbit：${details}`, 8000);
    return;
  }

  const messageCounts = new Map<string, number>();
  for (const failure of report.failed) {
    messageCounts.set(failure.message, (messageCounts.get(failure.message) ?? 0) + 1);
  }
  const commonFailure = [...messageCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const firstBook = report.failed.find((failure) => failure.bookTitle)?.bookTitle;
  const firstMessage = commonFailure?.[0] ?? "未知错误";
  const failedBookCount = commonFailure?.[1] ?? report.failed.length;
  const errorDetail = [
    firstBook ? `首个失败书籍：《${firstBook}》` : "",
    failedBookCount > 1 ? `${failedBookCount} 项：${firstMessage}` : firstMessage,
  ].filter(Boolean).join("；");
  new Notice(`BookOrbit：${details}\n${errorDetail}`, 15000);
}
