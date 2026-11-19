import { createHash } from "node:crypto";
import type { JobMode, JsonObject } from "../../../contracts/types.ts";
export const parse = (value: unknown, fallback: any = {}) => {
  try {
    return typeof value === "string" ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
};
export const numberOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
export const string = (v: unknown, fallback = "") =>
  typeof v === "string" || typeof v === "number" ? String(v) : fallback;
export const timestamp = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
export const asObject = (v: unknown): JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : {};
export const safeRemoteUrl = (value: unknown) => {
  if (typeof value !== "string") return "";
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? value
      : "";
  } catch {
    return "";
  }
};
export function mergeKnown(old: JsonObject, next: JsonObject): JsonObject {
  const result = { ...old };
  for (const [key, value] of Object.entries(next)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    if (value === undefined || value === null || (value === "" && result[key]))
      continue;
    result[key] =
      value && typeof value === "object" && !Array.isArray(value)
        ? mergeKnown(asObject(old[key]), value)
        : value;
  }
  return result;
}
/** 任务类型与输入指纹：不同模式互不阻塞，同一模式按指纹幂等去重。 */
export const jobFingerprint = (
  mode: JobMode,
  windowSeconds = 5,
  engine = "local",
): string =>
  createHash("sha256")
    .update(
      mode === "hook"
        ? `hook:${windowSeconds}`
        : mode === "full"
          ? "full:v1"
          : `transcript:${engine}`,
    )
    .digest("hex")
    .slice(0, 16);
