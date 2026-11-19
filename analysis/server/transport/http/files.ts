import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fail } from "./primitives.ts";
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".wav": "audio/wav",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};
export function inside(root: string, target: string) {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}
export async function fileResponse(
  req: IncomingMessage,
  res: ServerResponse,
  root: string,
  relative: string,
  cache = false,
) {
  const target = path.resolve(root, relative);
  if (!inside(root, target)) throw fail("路径不可访问", 403);
  let realRoot: string, realTarget: string, info;
  try {
    realRoot = await realpath(root);
    realTarget = await realpath(target);
    info = await stat(realTarget);
  } catch {
    throw fail("文件不存在", 404);
  }
  if (!inside(realRoot, realTarget) || !info.isFile())
    throw fail("文件不可访问", 404);
  const headers: Record<string, string | number> = {
    "Content-Type":
      MIME[path.extname(realTarget).toLowerCase()] ||
      "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": cache ? "private, max-age=3600" : "no-cache",
  };
  const range = req.headers.range;
  let start = 0,
    end = info.size - 1,
    status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || !info.size || (!match[1] && !match[2])) {
      res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
      res.end();
      return;
    }
    if (!match[1]) {
      const count = Number(match[2]);
      if (count <= 0) {
        res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
        res.end();
        return;
      }
      start = Math.max(0, info.size - count);
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), end) : end;
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start > end ||
      start >= info.size
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
      res.end();
      return;
    }
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
  }
  headers["Content-Length"] = info.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD" || !info.size) {
    res.end();
    return;
  }
  const stream = createReadStream(realTarget, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}
