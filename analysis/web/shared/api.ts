export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    ...init,
    headers,
    cache: "no-store",
    credentials: "same-origin",
  });
  let result: unknown;
  const contentType = response.headers.get("Content-Type") || "";
  if (contentType.includes("json")) result = await response.json();
  else result = { error: (await response.text()).slice(0, 300) };
  if (!response.ok) {
    const error = result as { error?: string; detail?: string; code?: string };
    throw new ApiError(
      `${error.error || `请求失败（${response.status}）`}${error.detail ? `：${error.detail}` : ""}`,
      response.status,
      error.code,
    );
  }
  return result as T;
}
export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "请求未完成，请稍后重试。";
