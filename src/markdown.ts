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
      queued: 0,
      failed: [],
      warnings: [],
    };

    try {
      await this.ensureFolder(this.options.config.syncFolder);
      const books = await this.options.api.allBooks((page, total) => this.options.onProgress?.(Math.min(page * 100, total), total));
      let current = 0;
      for (let offset = 0; offset < books.length; offset += 8) {
        const batch = books.slice(offset, offset + 8);
        await Promise.all(
          batch.map(async (book) => {
            current += 1;
            this.options.onProgress?.(current, books.length);
            try {
              const annotations = await this.options.api.annotations(book.id);
              if (!this.shouldSyncBook(book, annotations)) return;
              const result = await this.writeBook(book, annotations);
              if (result.created) report.booksCreated += 1;
              else report.booksUpdated += 1;
              report.highlightsAdded += result.added;
              report.highlightsUpdated += result.updated;
              report.remoteMissing += result.remoteMissing;
              if (result.rebuilt) report.warnings.push(`${book.title ?? `书籍 ${book.id}`} 的划线标记区已重建。`);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              report.failed.push({ bookId: book.id, message });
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
      const status = String(book.readStatus ?? book.status ?? "").toLowerCase();
      return ["reading", "in-progress", "currently-reading", "在读"].includes(status) || Number(book.readingProgress ?? 0) > 0;
    }
    return false;
  }

  private async writeBook(book: BookOrbitBook, annotations: BookOrbitAnnotation[]): Promise<{
    created: boolean;
    added: number;
    updated: number;
    remoteMissing: number;
    rebuilt: boolean;
  }> {
    const title = book.title?.trim() || `BookOrbit 书籍 ${book.id}`;
    const author = book.authors?.filter(Boolean).join(", ") || "未知作者";
    const path = await this.uniquePath(`${this.options.config.syncFolder}/${cleanFileName(`${title} - ${author}`)}.md`, book.id);
    const existing = this.options.app.vault.getAbstractFileByPath(path);
    const currentText = existing instanceof TFile ? await this.options.app.vault.read(existing) : "";
    const parsed = parseNote(currentText);
    const localIds = new Set(parsed.highlightIds);
    const remoteIds = new Set(annotations.map((annotation) => String(annotation.id)));
    const missing = parsed.highlightIds.filter((id) => !remoteIds.has(id));
    const renderAnnotations = [...annotations, ...parsed.localBlocks.filter((block) => missing.includes(block.id)).map((block) => block.annotation)];
    const annotationBlock = renderHighlightBlock(renderAnnotations, this.options.config.serverUrl, book.id);
    const body = replaceHighlightBlock(parsed.body, annotationBlock);
    const frontmatter = updateFrontmatter(parsed.frontmatter, buildFrontmatter(book, this.options.config.serverUrl, annotations.length));
    const nextText = `${frontmatter}\n${body.trimStart()}\n`;

    if (existing instanceof TFile) await this.options.app.vault.modify(existing, nextText);
    else await this.options.app.vault.create(path, nextText);

    const added = annotations.filter((annotation) => !localIds.has(String(annotation.id))).length;
    const updated = annotations.filter((annotation) => localIds.has(String(annotation.id))).length;
    return {
      created: !(existing instanceof TFile),
      added,
      updated,
      remoteMissing: missing.length,
      rebuilt: !parsed.hasMarkers && currentText.length > 0,
    };
  }

  private async ensureFolder(folder: string): Promise<void> {
    const clean = normalizePath(folder).replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    const parts = clean.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.options.app.vault.getAbstractFileByPath(current)) await this.options.app.vault.createFolder(current);
    }
  }

  private async uniquePath(candidate: string, bookId: number): Promise<string> {
    const file = this.options.app.vault.getAbstractFileByPath(candidate);
    if (!file || !(file instanceof TFile)) return normalizePath(candidate);
    const existing = await this.options.app.vault.read(file);
    const idMatch = existing.match(/^bookorbit_id:\s*["']?(\d+)/m);
    if (idMatch?.[1] === String(bookId)) return normalizePath(candidate);
    const stem = candidate.replace(/\.md$/i, "");
    return normalizePath(`${stem} - ${shortId(bookId)}.md`);
  }
}

function parseNote(text: string): {
  frontmatter: string;
  body: string;
  highlightIds: string[];
  localBlocks: { id: string; annotation: BookOrbitAnnotation }[];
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
  const highlightIds = [...managed.matchAll(/\^bo-([a-zA-Z0-9_-]+)/g)].map((match) => match[1]);
  const localBlocks = [...managed.matchAll(/<!-- bo-data:([^>]+) -->([\s\S]*?)\^bo-([a-zA-Z0-9_-]+)/g)].map((match) => {
    try {
      const parsed = JSON.parse(decodeURIComponent(match[1])) as BookOrbitAnnotation;
      return { id: match[3], annotation: parsed };
    } catch {
      return null;
    }
  }).filter((block): block is { id: string; annotation: BookOrbitAnnotation } => block !== null);
  return { frontmatter, body, highlightIds, localBlocks, hasMarkers: start >= 0 && end >= 0 };
}

function buildFrontmatter(book: BookOrbitBook, serverUrl: string, highlightCount: number): string {
  const authors = book.authors?.length ? book.authors : ["未知作者"];
  const format = book.files?.find((file) => file.role === "primary")?.format ?? book.files?.[0]?.format ?? "epub";
  const statusRaw = book.readStatus ?? book.status ?? "";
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
    "  - 读书",
    "---",
  ];
  return lines.join("\n");
}

function mapStatus(status: string): string {
  const normalized = status.toLowerCase();
  if (["read", "completed", "finished", "读完"].includes(normalized)) return "读完";
  if (["reading", "in-progress", "currently-reading", "在读"].includes(normalized)) return "在读";
  if (["dropped", "abandoned", "弃读"].includes(normalized)) return "弃读";
  return "想读";
}

function updateFrontmatter(existing: string, managed: string): string {
  if (!existing) return managed;
  const existingLines = existing.split("\n");
  const managedLines = managed.split("\n");
  const unknown: string[] = [];
  const customTags: string[] = [];
  let readingTags = false;
  for (let index = 1; index < existingLines.length - 1; index += 1) {
    const line = existingLines[index] ?? "";
    if (/^tags:\s*$/.test(line)) {
      readingTags = true;
      continue;
    }
    if (readingTags && /^\s+-\s+/.test(line)) {
      customTags.push(line.replace(/^\s+-\s+/, "").replace(/^["']|["']$/g, ""));
      continue;
    }
    if (readingTags && line.trim() && !/^\s/.test(line)) readingTags = false;
    const key = line.match(/^([A-Za-z0-9_-]+):/)?.[1];
    if (!key || !MANAGED_FRONTMATTER.has(key)) unknown.push(line);
  }
  const tagIndex = managedLines.findIndex((line) => line === "tags:");
  if (tagIndex >= 0) {
    const insertAt = managedLines.findIndex((line, index) => index > tagIndex && line === "---");
    const uniqueTags = [...new Set(["读书", ...customTags.filter((tag) => tag !== "读书")])];
    managedLines.splice(tagIndex + 1, Math.max(0, insertAt - tagIndex - 1), ...uniqueTags.map((tag) => `  - ${yamlScalar(tag)}`));
  }
  const insertAt = managedLines.length - 1;
  managedLines.splice(insertAt, 0, ...unknown.filter((line) => line.trim() !== ""));
  return managedLines.join("\n");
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
      const quote = annotation.text
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join("\n");
      const cfi = annotation.cfi ? `?format=epub&cfi=${encodeURIComponent(annotation.cfi)}` : "";
      const fileId = annotation.jumpFileId ? `/${annotation.jumpFileId}` : "";
      const url = `${serverUrl.replace(/\/+$/, "")}/read/${bookId}${fileId}${cfi}`;
      const time = toIsoDate(annotation.highlightedAt) ?? annotation.highlightedAt;
      const payload = encodeURIComponent(JSON.stringify(annotation));
      lines.push(`${quote}\n> — [原文位置](${url}) · ${time}`);
      if (annotation.note?.trim()) lines.push(`\n${annotation.note.trim()}`);
      lines.push(`\n<!-- bo-data:${payload} -->\n^bo-${annotation.id}\n`);
    }
  }
  lines.push(HIGHLIGHTS_END);
  return lines.join("\n");
}

export function showSyncReport(report: SyncReport): void {
  const details = [
    `新增书籍 ${report.booksCreated}`,
    `新增划线 ${report.highlightsAdded}`,
    `更新划线 ${report.highlightsUpdated}`,
    `远端消失 ${report.remoteMissing}`,
    `失败 ${report.failed.length}`,
  ].join(" · ");
  new Notice(`BookOrbit：${details}`, 8000);
}
