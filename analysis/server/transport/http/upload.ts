import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { StoragePort } from "../../../contracts/storage.ts";
import { mediaUrl, probeVideo } from "../../infrastructure/media/files.ts";
import { runProcess } from "../../infrastructure/media/process.ts";
import { runtimePaths } from "../../infrastructure/media/runtime.ts";

import { fail, json } from "./primitives.ts";
export async function upload(
  store: Pick<
    StoragePort,
    | "dataDir"
    | "transaction"
    | "upsertEntity"
    | "setLocalMedia"
    | "setVideoMediaMetadata"
    | "addEvent"
    | "getVideo"
  >,
  req: IncomingMessage,
  res: ServerResponse,
) {
  let name = String(req.headers["x-file-name"] || "video.mp4");
  try {
    name = decodeURIComponent(name);
  } catch {
    throw fail("文件名编码错误");
  }
  name = path.basename(name.replace(/\\/g, "/")).slice(0, 240);
  const extension = path.extname(name).toLowerCase();
  if (![".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"].includes(extension))
    throw fail("请选择 MP4、MOV、WebM、MKV 或 AVI 视频文件");
  const max = 512 * 1024 * 1024;
  if (Number(req.headers["content-length"]) > max)
    throw fail("单个视频不能超过 512 MB", 413);
  const id = `local-${randomUUID()}`,
    relative = `uploads/${id}${extension}`;
  const directory = path.join(store.dataDir, "media", "uploads");
  await mkdir(directory, { recursive: true });
  const filename = path.join(store.dataDir, "media", relative);
  const coverFilename = path.join(directory, `${id}.jpg`);
  let size = 0;
  const ingestStartedAt = Date.now();
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      callback(size > max ? fail("单个视频不能超过 512 MB", 413) : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, createWriteStream(filename, { flags: "wx" }));
    if (!size) throw fail("视频文件为空");
    if (Date.now() - ingestStartedAt > 10 * 60 * 1000)
      throw fail("视频上传耗时过长，请重试。");
    let metadata;
    try {
      metadata = await probeVideo(filename);
      await runProcess(
        runtimePaths().ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          filename,
          "-frames:v",
          "1",
          "-vf",
          "scale=512:-2",
          "-q:v",
          "3",
          coverFilename,
        ],
        15000,
      );
    } catch (error) {
      throw fail(
        `视频校验失败：${error instanceof Error ? error.message : "无法读取媒体轨道"}`,
      );
    }
    store.transaction(() => {
      store.upsertEntity("video", id, {
        aweme_id: id,
        desc: name.replace(/\.[^.]+$/, ""),
        author: { nickname: "本地导入" },
        _collectedAt: Date.now(),
        _updatedAt: Date.now(),
        _source: "local-upload",
      });
      store.setLocalMedia(id, relative);
      store.setVideoMediaMetadata(id, {
        durationMs: metadata.duration * 1000,
        coverUrl: mediaUrl(store.dataDir, coverFilename),
      });
      store.addEvent("video.uploaded", { videoId: id });
    });
    return json(res, 201, { video: store.getVideo(id) });
  } catch (error) {
    await unlink(filename).catch(() => {});
    await unlink(coverFilename).catch(() => {});
    throw error;
  }
}
