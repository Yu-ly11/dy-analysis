import type { JsonObject } from "../../../contracts/types.ts";
export const object = (v: any): v is JsonObject =>
  !!v && typeof v === "object" && !Array.isArray(v);
export const fail = (message: string, status = 400) =>
  Object.assign(new Error(message), { status });
export const safeId = (v: any) =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= 250 &&
  !/[\x00-\x1f]/.test(v);
export const clampInt = (
  value: string | null,
  fallback: number,
  max: number,
) =>
  Number.isFinite(Number(value)) && Number(value) > 0
    ? Math.min(max, Math.floor(Number(value)))
    : fallback;
export function requireRecord(value: any): JsonObject {
  if (!object(value)) throw fail("请求对象格式错误");
  return value;
}
