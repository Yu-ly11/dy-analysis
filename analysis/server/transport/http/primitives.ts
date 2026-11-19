import type { IncomingMessage, ServerResponse } from "node:http";
import { fail } from "../../modules/shared/validation.ts";
export {
  clampInt,
  fail,
  object,
  requireRecord,
  safeId,
} from "../../modules/shared/validation.ts";
export async function jsonBody(
  req: IncomingMessage,
  max = 20 * 1024 * 1024,
): Promise<any> {
  if (
    !req.headers["content-type"]?.toLowerCase().startsWith("application/json")
  )
    throw fail("请求需要使用 application/json", 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw fail("请求数据过大，请分批同步或导入", 413);
    chunks.push(chunk);
  }
  try {
    return size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
  } catch {
    throw fail("JSON 格式错误");
  }
}
export function json(res: ServerResponse, status: number, value: any) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
  return true as const;
}
