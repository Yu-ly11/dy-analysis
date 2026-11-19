import type {
  OpeningMedia,
  CachedTranscription,
  FullAudio,
} from "../../../contracts/media.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { FrameInput } from "../../../contracts/analysis.ts";
import { validateWindowSeconds } from "../../modules/analysis/window.ts";

import { asr } from "../asr/local.ts";
import { runProcess } from "./process.ts";
import { runtimePaths } from "./runtime.ts";
const CDN_DOMAINS = [
  "douyin.com",
  "douyinvod.com",
  "douyincdn.com",
  "amemv.com",
  "snssdk.com",
  "iesdouyin.com",
  "bytecdn.cn",
  "byteimg.com",
];
export function validateMediaUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !CDN_DOMAINS.some(
      (d) => url.hostname === d || url.hostname.endsWith(`.${d}`),
    )
  )
    throw new Error(
      "媒体地址不属于允许的抖音 HTTPS 媒体域名，请通过插件重新采集。",
    );
  return url;
}
async function downloadMedia(
  value: string,
  destination: string,
  externalSignal?: AbortSignal,
) {
  let url = validateMediaUrl(value);
  const signal = AbortSignal.any([
    AbortSignal.timeout(60000),
    ...(externalSignal ? [externalSignal] : []),
  ]);
  for (let redirect = 0; redirect < 6; redirect++) {
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": "Mozilla/5.0",
        Referer: "https://www.douyin.com/",
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("视频下载重定向缺少目标地址。");
      url = validateMediaUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(
        `视频下载失败（HTTP ${response.status}），可能需要插件刷新媒体地址。`,
      );
    }
    const maximum = 500 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > maximum) {
      await response.body.cancel();
      throw new Error("视频文件超过500MB限制，请上传较小的视频。");
    }
    const file = await open(destination, "w");
    let written = 0;
    try {
      for await (const bytes of response.body as any) {
        written += bytes.length;
        if (written > maximum) throw new Error("视频文件超过500MB限制。");
        await file.write(bytes);
      }
    } finally {
      await file.close();
    }
    if (written < 1024)
      throw new Error("取得的媒体内容过小，可能不是有效视频。");
    return;
  }
  throw new Error("视频下载重定向次数过多。");
}

export const mediaKey = (videoId: string) =>
  createHash("sha256").update(videoId).digest("hex").slice(0, 24);
export const mediaUrl = (dataDir: string, file: string) =>
  "/media/" +
  path
    .relative(path.join(dataDir, "media"), file)
    .split(path.sep)
    .map(encodeURIComponent)
    .join("/");

export async function acquireVideo(
  dataDir: string,
  video: any,
  refresh?: () => Promise<any>,
  signal?: AbortSignal,
) {
  const root = path.resolve(dataDir, "media");
  await mkdir(root, { recursive: true });
  if (video.localMediaPath) {
    const target = await realpath(path.resolve(root, video.localMediaPath));
    const relative = path.relative(await realpath(root), target);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw new Error("本地视频路径无效。");
    if ((await stat(target)).size > 500 * 1024 * 1024)
      throw new Error("本地视频过大。");
    return target;
  }
  const folder = path.join(root, mediaKey(video.id));
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, "source.mp4");
  if (existsSync(file) && (await stat(file)).size > 1024) {
    try {
      await probeVideo(file);
      return file;
    } catch {
      /* A partial or corrupted cache must not count as a hit. */
    }
  }
  let lastError = "没有可用的视频地址，请通过插件补全或重新采集。";
  for (let pass = 0; pass < 2; pass++) {
    signal?.throwIfAborted();
    const urls = [
      ...new Set(
        [
          video.videoUrl,
          video.playUri
            ? `https://www.douyin.com/aweme/v1/play/?video_id=${encodeURIComponent(video.playUri)}`
            : "",
        ].filter(Boolean),
      ),
    ] as string[];
    for (const url of urls) {
      const temporary = path.join(folder, `source-${randomUUID()}.partial`);
      try {
        await downloadMedia(url, temporary, signal);
        await probeVideo(temporary);
        await rename(temporary, file);
        return file;
      } catch (error) {
        await unlink(temporary).catch(() => {});
        lastError = error instanceof Error ? error.message : "视频获取失败。";
      }
    }
    if (pass === 0 && refresh) {
      signal?.throwIfAborted();
      const record = await refresh();
      if (record) {
        video = {
          ...video,
          videoUrl: record.video_url || record.videoUrl || video.videoUrl,
          playUri: record.play_uri || record.playUri || video.playUri,
        };
        continue;
      }
    }
    break;
  }
  throw new Error(lastError);
}

export async function probeVideo(source: string) {
  const { stdout } = await runProcess(runtimePaths().ffprobe, [
    "-v",
    "error",
    "-show_format",
    "-show_streams",
    "-of",
    "json",
    source,
  ]);
  const probe = JSON.parse(stdout);
  const stream = probe.streams?.find((s: any) => s.codec_type === "video");
  const duration = Number(probe.format?.duration || stream?.duration);
  if (!stream || !Number.isFinite(duration) || duration < 0.15)
    throw new Error("媒体中没有可处理的视频轨道或有效时长。");
  return {
    duration,
    width: Number(stream.width),
    height: Number(stream.height),
    hasAudio: !!probe.streams.find((s: any) => s.codec_type === "audio"),
  };
}

export async function extractOpening(
  dataDir: string,
  source: string,
  videoId: string,
  jobId: string,
  windowSeconds = 3,
): Promise<OpeningMedia> {
  validateWindowSeconds(windowSeconds);
  const probe = await probeVideo(source);
  const actualSeconds = Math.min(windowSeconds, probe.duration);
  const sourceStat = await stat(source);
  const preparationVersion = createHash("sha256")
    .update(
      `opening-v2:${windowSeconds}:${sourceStat.size}:${sourceStat.mtimeMs}`,
    )
    .digest("hex")
    .slice(0, 18);
  const folder = path.join(
    dataDir,
    "media",
    mediaKey(videoId),
    `prep-${preparationVersion}`,
  );
  await mkdir(folder, { recursive: true });
  const opening = path.join(folder, "opening.mp4");
  const manifest = path.join(folder, "preparation.json");
  try {
    const cached = JSON.parse(await readFile(manifest, "utf8"));
    const files = [
      cached.opening,
      ...(cached.frames || []).map((f: any) => f.path),
      ...(cached.audioPath ? [cached.audioPath] : []),
    ];
    if (
      cached.frames?.length &&
      files.every(
        (file: string) =>
          typeof file === "string" &&
          path.dirname(file) === folder &&
          existsSync(file),
      )
    )
      return { ...cached, cacheHit: true };
  } catch {
    /* A missing/incomplete preparation is rebuilt; it is not a successful cache hit. */
  }
  const width = Math.max(2, Math.min(720, Math.floor(probe.width / 2) * 2));
  await runProcess(runtimePaths().ffmpeg, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    source,
    "-t",
    String(actualSeconds),
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    `scale=${width}:-2`,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-movflags",
    "+faststart",
    opening,
  ]);
  const frames: FrameInput[] = [];
  const step = Math.max(0.5, actualSeconds / 12);
  const times = Array.from(
    { length: Math.ceil(actualSeconds / step) },
    (_, i) => Number((i * step).toFixed(3)),
  ).filter((t) => t < actualSeconds - 0.05);
  for (const time of times) {
    const file = path.join(folder, `frame-${frames.length}.jpg`);
    await runProcess(
      runtimePaths().ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        String(time),
        "-i",
        opening,
        "-frames:v",
        "1",
        "-vf",
        "scale=512:-2",
        "-q:v",
        "3",
        file,
      ],
      15000,
    );
    if (!(await stat(file)).size) throw new Error("开头画面提取失败。");
    frames.push({
      id: `f${frames.length}`,
      time,
      path: file,
      url: mediaUrl(dataDir, file),
    });
  }
  let audioPath: string | null = null;
  if (probe.hasAudio) {
    audioPath = path.join(folder, "audio.wav");
    await runProcess(
      runtimePaths().ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        opening,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        audioPath,
      ],
      15000,
    );
  }
  const result = {
    source,
    opening,
    audioPath,
    frames,
    hasAudio: probe.hasAudio,
    duration: actualSeconds,
    windowSeconds,
    videoUrl: mediaUrl(dataDir, source),
    openingUrl: mediaUrl(dataDir, opening),
    audioUrl: audioPath ? mediaUrl(dataDir, audioPath) : null,
  };
  const temporary = `${manifest}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(result), "utf8");
  await rename(temporary, manifest);
  return { ...result, cacheHit: false };
}

export async function transcribeCached(
  audioPath: string,
  windowSeconds = 3,
): Promise<CachedTranscription> {
  const language = process.env.ASR_LANGUAGE || "zh";
  const file = path.join(
    path.dirname(audioPath),
    `transcript-small-v2-${windowSeconds}-${/^[a-z]{2}$/.test(language) ? language : "auto"}.json`,
  );
  try {
    const cached = JSON.parse(await readFile(file, "utf8"));
    if (
      Array.isArray(cached.segments) &&
      cached.segments.every(
        (s: any) =>
          typeof s.id === "string" &&
          typeof s.text === "string" &&
          s.start >= 0 &&
          s.end <= windowSeconds &&
          s.end >= s.start,
      )
    )
      return { ...cached, cacheHit: true };
  } catch {
    /* Re-run ASR if there is no valid completed transcript. */
  }
  const result = await asr.request(audioPath, windowSeconds);
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(result), "utf8");
  await rename(temporary, file);
  return { ...result, cacheHit: false };
}

// ── 下一版：全文转写与全片分析 ───────────────────────────────────────

/** 媒体版本指纹：同一视频文件的不同版本（大小/修改时间变化）视为新版本。 */
export async function mediaVersionOf(source: string): Promise<string> {
  const info = await stat(source);
  return createHash("sha256")
    .update(`${source}:${info.size}:${info.mtimeMs}`)
    .digest("hex")
    .slice(0, 18);
}

export const fullAudioVersion = async (source: string) =>
  createHash("sha256")
    .update(`full-audio-v1:${await mediaVersionOf(source)}`)
    .digest("hex")
    .slice(0, 18);

/** 提取全片单声道 16k WAV（不截断），供全文转写使用。 */
export async function extractFullAudio(
  dataDir: string,
  source: string,
  videoId: string,
): Promise<FullAudio> {
  const probe = await probeVideo(source);
  const version = await fullAudioVersion(source);
  const folder = path.join(
    dataDir,
    "media",
    mediaKey(videoId),
    `audio-${version}`,
  );
  await mkdir(folder, { recursive: true });
  const audioPath = path.join(folder, "full.wav");
  const manifest = path.join(folder, "audio.json");
  try {
    const cached = JSON.parse(await readFile(manifest, "utf8"));
    if (
      cached.audioPath &&
      existsSync(cached.audioPath) &&
      (await stat(cached.audioPath)).size > 1000
    )
      return {
        ...cached,
        cacheHit: true,
        duration: probe.duration,
        hasAudio: probe.hasAudio,
      };
  } catch {
    /* Rebuild when missing. */
  }
  if (!probe.hasAudio) {
    const result = {
      audioPath: null,
      duration: probe.duration,
      hasAudio: false,
      cacheHit: false,
      url: null,
    };
    await writeFile(manifest, JSON.stringify(result), "utf8");
    return result;
  }
  await runProcess(
    runtimePaths().ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      source,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      audioPath,
    ],
    120000,
  );
  if ((await stat(audioPath)).size < 1000)
    throw new Error("全片音频提取失败。");
  const result = {
    audioPath,
    duration: probe.duration,
    hasAudio: true,
    cacheHit: false,
    url: mediaUrl(dataDir, audioPath),
  };
  await writeFile(manifest, JSON.stringify(result), "utf8");
  return result;
}

/** 只读取媒体时长（音频或视频通用），不要求视频轨道。 */
export async function probeDuration(source: string) {
  const { stdout } = await runProcess(runtimePaths().ffprobe, [
    "-v",
    "error",
    "-show_format",
    "-of",
    "json",
    source,
  ]);
  const duration = Number(JSON.parse(stdout).format?.duration);
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error("媒体时长无效，无法分段处理。");
  return duration;
}

/** 长音频分块：每块不超过 chunkSeconds，避免单次转写输入过大。返回块文件与原始时间范围。 */
export async function chunkAudio(
  dataDir: string,
  audioPath: string,
  videoId: string,
  chunkSeconds = 240,
) {
  const duration = await probeDuration(audioPath);
  const folder = path.join(
    dataDir,
    "media",
    mediaKey(videoId),
    `chunks-${chunkSeconds}`,
  );
  await mkdir(folder, { recursive: true });
  const chunks: { path: string; start: number; end: number }[] = [];
  const count = Math.max(1, Math.ceil(duration / chunkSeconds));
  for (let index = 0; index < count; index++) {
    const start = index * chunkSeconds;
    const file = path.join(folder, `chunk-${index}.wav`);
    if (!existsSync(file) || (await stat(file)).size < 1000) {
      await runProcess(
        runtimePaths().ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-ss",
          String(start),
          "-t",
          String(chunkSeconds),
          "-i",
          audioPath,
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          file,
        ],
        60000,
      );
    }
    chunks.push({
      path: file,
      start,
      end: Math.min(duration, start + chunkSeconds),
    });
  }
  return { chunks, duration };
}

/** 关键帧采样：按给定时间点取帧（全片分段代表帧），每点一张 512 宽 JPEG。 */
export async function extractFramesAt(
  dataDir: string,
  source: string,
  videoId: string,
  times: number[],
  prefix = "f",
) {
  const folder = path.join(
    dataDir,
    "media",
    mediaKey(videoId),
    `frames-${createHash("sha256")
      .update(`${prefix}:${times.join(",")}`)
      .digest("hex")
      .slice(0, 14)}`,
  );
  await mkdir(folder, { recursive: true });
  const frames: FrameInput[] = [];
  for (let index = 0; index < times.length; index++) {
    const time = Math.max(
      0.05,
      Math.min(times[index], Math.max(0, times[index])),
    );
    const file = path.join(folder, `frame-${index}.jpg`);
    if (!existsSync(file) || (await stat(file)).size < 100) {
      await runProcess(
        runtimePaths().ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-ss",
          String(time),
          "-i",
          source,
          "-frames:v",
          "1",
          "-vf",
          "scale=512:-2",
          "-q:v",
          "3",
          file,
        ],
        20000,
      );
      if ((await stat(file)).size < 100)
        throw new Error(`第 ${time.toFixed(1)} 秒代表帧提取失败。`);
    }
    frames.push({
      id: `${prefix}${index}`,
      time: Number(time.toFixed(3)),
      path: file,
      url: mediaUrl(dataDir, file),
    });
  }
  return frames;
}
