export function normalizeServerUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function cleanFileName(value: string, fallback = "未命名书籍"): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  return cleaned || fallback;
}

export function shortId(id: number | string): string {
  return String(id).replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "book";
}

export function toIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

export function escapeYaml(value: unknown): string {
  const text = String(value ?? "");
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function yamlScalar(value: unknown): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return escapeYaml(value);
}

export function formatDuration(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

export function parseSseData(text: string): unknown[] {
  return text
    .split(/\r?\n\r?\n/)
    .flatMap((block) => {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      if (!data) return [];
      try {
        return [JSON.parse(data)];
      } catch {
        return [];
      }
    });
}

export function isEpub(format: string | null | undefined): boolean {
  return String(format ?? "").toLowerCase() === "epub";
}
