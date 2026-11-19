export const DEFAULT_WINDOW_SECONDS = 5;
export const MAX_WINDOW_SECONDS = 30;
export function validateWindowSeconds(
  value: unknown = DEFAULT_WINDOW_SECONDS,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_WINDOW_SECONDS
  )
    throw Object.assign(new Error("开头分析时长应为1–30秒的整数。"), {
      status: 400,
    });
  return value;
}
