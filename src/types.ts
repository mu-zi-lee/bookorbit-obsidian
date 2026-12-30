export interface BookOrbitConfig {
  serverUrl: string;
  apiKeySecretName: string;
  syncFolder: string;
  syncScope: "all" | "highlights" | "reading";
  autoSyncOnStartup: boolean;
  syncIntervalMinutes: number;
  dashboardYearGoal: number;
  dashboardCards: string[];
  cacheLimitMb: number;
  cacheEnabled: boolean;
}

export const DEFAULT_CONFIG: BookOrbitConfig = {
  serverUrl: "",
  apiKeySecretName: "bookorbit-api-key",
  syncFolder: "读书",
  syncScope: "highlights",
  autoSyncOnStartup: false,
  syncIntervalMinutes: 0,
  dashboardYearGoal: 12,
  dashboardCards: ["currentlyReading", "highlights", "time", "calendar", "streak", "goal", "sync"],
  cacheLimitMb: 512,
  cacheEnabled: true,
};

export interface BookOrbitCapabilities {
  serverVersion: string;
  minimumVersion: string;
  apiKey: boolean;
  booksQuery: boolean;
  annotations: boolean;
  readingProgress: boolean;
  readingSessions: boolean;
  epub: boolean;
  dashboard: boolean;
  features: Record<string, unknown>;
  warnings: string[];
}

export interface BookOrbitBookFile {
  id: number;
  format: string | null;
  role?: string;
  filename?: string | null;
}

export interface BookOrbitBook {
  id: number;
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

export interface ReadingProgress {
  fileId: number;
  percentage: number;
  updatedAt: string | null;
  text?: { cfi: string | null; page: number | null; updatedAt?: string | null };
  narration?: { seconds: number | null; fragment: string | null; sectionIndex: number | null };
  [key: string]: unknown;
}

export interface ReadingSession {
  sessionId: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  progressDelta: number | null;
  endProgress: number;
  sessionType?: "read" | "tts" | "listen";
}

export interface SyncQueueEntry {
  id: string;
  kind: "annotation-create" | "annotation-update" | "annotation-delete" | "progress" | "session";
  createdAt: string;
  bookId?: number;
  fileId?: number;
  annotationId?: number;
  cfi?: string | null;
  text?: string;
  color?: string;
  payload: Record<string, unknown>;
  attempts: number;
  state: "pending" | "conflict" | "done";
  error?: string;
}

export interface DashboardSnapshot {
  fetchedAt: string;
  stale: boolean;
  currentlyReading: unknown;
  highlights: unknown;
  readingStreak: unknown;
  readingGoal: unknown;
  timeToRead: unknown;
  yourWeek: unknown;
  serverVersion?: string;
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
  queued: number;
  failed: { bookId?: number; message: string }[];
  warnings: string[];
}

export interface BookQueryResponse {
  items?: unknown[];
  books?: unknown[];
  total?: number;
  page?: number;
  size?: number;
}
