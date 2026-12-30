export interface BookOrbitConfig {
  serverUrl: string;
  apiKeySecretName: string;
  syncFolder: string;
  syncScope: "all" | "highlights" | "reading";
  excludedLibraryIds: number[];
  autoSyncOnStartup: boolean;
  syncIntervalMinutes: number;
  incrementalBackup: boolean;
  backupRetention: number;
}

export const DEFAULT_CONFIG: BookOrbitConfig = {
  serverUrl: "",
  apiKeySecretName: "bookorbit-api-key",
  syncFolder: "读书",
  syncScope: "highlights",
  excludedLibraryIds: [],
  autoSyncOnStartup: false,
  syncIntervalMinutes: 0,
  incrementalBackup: true,
  backupRetention: 30,
};

export interface BookOrbitBookFile {
  id: number;
  format: string | null;
  role?: string;
  filename?: string | null;
}

export interface BookOrbitLibrary {
  id: number;
  name: string;
}

export interface BookOrbitBook {
  id: number;
  libraryId?: number;
  libraryIds?: number[];
  title: string | null;
  authors: string[];
  status: string | null;
  readStatus?: string | null;
  rating: number | null;
  ratingExact?: number | null;
  readingProgress: number | null;
  isbn13?: string | null;
  language?: string | null;
  tags?: string[];
  files: BookOrbitBookFile[];
  coverVersion?: string;
  hasCover?: boolean;
  updatedAt?: string | null;
  lastReadAt?: string | null;
  metadata?: Record<string, unknown>;
}

export interface BookOrbitAnnotation {
  id: number;
  bookId: number;
  cfi: string | null;
  jumpFileId: number | null;
  text: string;
  color: string;
  style: string;
  note: string | null;
  chapterTitle: string | null;
  highlightedAt: string;
  createdAt: string;
  updatedAt?: string | null;
  positionStatus?: string | null;
  deletedAt?: string | null;
}

export interface SyncReport {
  startedAt: string;
  finishedAt: string;
  booksCreated: number;
  booksUpdated: number;
  highlightsAdded: number;
  highlightsUpdated: number;
  highlightsRemoved: number;
  remoteMissing: number;
  booksExcluded: number;
  queued: number;
  backupsCreated: number;
  failed: { bookId?: number; bookTitle?: string; message: string }[];
  annotationsFetched: number;
  warnings: string[];
}

export interface BookQueryResponse {
  items?: BookOrbitBook[];
  books?: unknown[];
  total?: number;
  bookTotal?: number;
  page?: number;
  size?: number;
}
