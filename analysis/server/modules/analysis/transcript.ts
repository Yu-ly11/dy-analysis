import type { MediaPort, LocalAsrPort } from "../../../contracts/media.ts";
export type TranscriptStore = Pick<StoragePort, "insertTranscriptVersion">;
import type { StoragePort } from "../../../contracts/storage.ts";
import type {
  JsonObject,
  ModelConfig,
  TranscriptSegment,
  TranscriptVersion,
} from "../../../contracts/types.ts";

export interface FullTranscriptionResult {
  text: string;
  segments: TranscriptSegment[];
  timing: "none" | "chunk" | "segment" | "word";
  timingSource: string | null;
  language: string | null;
  providerConfigSnapshot: JsonObject;
  elapsedMs: number;
}

/** 把分块转写结果合并为整条，并加上块偏移。本地引擎保留句级时间，API 引擎只标分块定位。 */
function mergeChunks(
  chunks: {
    start: number;
    end: number;
    text: string;
    segments?: TranscriptSegment[];
  }[],
  engine: "local" | "api",
  language: string | null,
): FullTranscriptionResult {
  const segments: TranscriptSegment[] = [];
  if (engine === "local") {
    for (const chunk of chunks) {
      for (const [index, segment] of (chunk.segments || []).entries()) {
        segments.push({
          id: `t${segments.length}`,
          start: Math.max(
            0,
            Number((chunk.start + (segment.start ?? 0)).toFixed(3)),
          ),
          end: Math.max(
            0,
            Number(
              (chunk.start + (segment.end ?? segment.start ?? 0)).toFixed(3),
            ),
          ),
          text: segment.text,
          ...(segment.words?.length
            ? {
                words: (segment.words as any[]).map((word) => ({
                  ...word,
                  start: Number((chunk.start + Number(word.start)).toFixed(3)),
                  end: Number((chunk.start + Number(word.end)).toFixed(3)),
                })),
              }
            : {}),
        });
      }
    }
  } else {
    // API 只返回全文，时间只能按分块定位，不伪造句级时间。
    for (const [index, chunk] of chunks.entries()) {
      if (!chunk.text.trim()) continue;
      segments.push({
        id: `t${segments.length}`,
        start: chunk.start,
        end: chunk.end,
        text: chunk.text.trim(),
      });
    }
  }
  return {
    text: segments
      .map((segment) => segment.text)
      .join("\n")
      .trim(),
    segments,
    timing: engine === "local" ? "segment" : "chunk",
    timingSource:
      engine === "local"
        ? "faster-whisper-small（模型估计，非人工标注）"
        : "API 分块定位（无句级时间）",
    language,
    providerConfigSnapshot: { engine },
    elapsedMs: 0,
  };
}

/**
 * 全片转写：媒体取得后调用。本地/API 由引擎参数决定；
 * 失败按所选引擎报错，不静默切换供应商。
 */
/** 保存转写为版本（人工校正走另一条来源路径）。 */
export function persistTranscript(
  store: TranscriptStore,
  videoId: string,
  mediaVersion: string | null,
  result: FullTranscriptionResult,
  source: "local_asr" | "api_asr",
): TranscriptVersion {
  return store.insertTranscriptVersion(videoId, {
    mediaVersion,
    source,
    text: result.text,
    segments: result.segments,
    timing: result.timing,
    timingSource: result.timingSource,
    language: result.language,
    providerConfigSnapshot: result.providerConfigSnapshot,
  });
}

export function createTranscriptionService(deps: {
  media: Pick<MediaPort, "extractFullAudio" | "chunkAudio">;
  asr: LocalAsrPort;
  transcribeApi: (
    config: ModelConfig,
    input: { audioPath: string },
    signal?: AbortSignal,
  ) => Promise<{ text: string; elapsedMs: number; usage: JsonObject }>;
}) {
  const { asr, transcribeApi } = deps;
  const { extractFullAudio, chunkAudio } = deps.media;
  async function runFullTranscription(
    store: TranscriptStore,
    input: {
      dataDir: string;
      videoId: string;
      source: string;
      engine: "local" | "api";
      config: ModelConfig;
    },
    onStage?: (stage: string, progress: number, artifacts?: JsonObject) => void,
    signal?: AbortSignal,
  ): Promise<FullTranscriptionResult> {
    const started = Date.now();
    onStage?.("audio", 25);
    const audio = await extractFullAudio(
      input.dataDir,
      input.source,
      input.videoId,
    );
    if (!audio.audioPath) {
      return {
        text: "",
        segments: [],
        timing: "none",
        timingSource: "无音轨",
        language: null,
        providerConfigSnapshot: { engine: input.engine },
        elapsedMs: Date.now() - started,
      };
    }
    onStage?.("transcribing", 40, { fullAudioUrl: audio.url });
    const { chunks } = await chunkAudio(
      input.dataDir,
      audio.audioPath,
      input.videoId,
    );
    const results: {
      start: number;
      end: number;
      text: string;
      segments?: TranscriptSegment[];
    }[] = [];
    let language: string | null = null;
    const chunkCount = chunks.length;
    for (const [index, chunk] of chunks.entries()) {
      signal?.throwIfAborted();
      onStage?.(
        "transcribing",
        40 + Math.round((index / Math.max(1, chunkCount)) * 45),
        {
          chunk: {
            index: index + 1,
            total: chunkCount,
            start: chunk.start,
            end: chunk.end,
          },
        },
      );
      if (input.engine === "local") {
        const result = await asr.request(chunk.path, 0, 300000);
        results.push({
          start: chunk.start,
          end: chunk.end,
          text: result.segments
            .map((s) => s.text)
            .join(" ")
            .trim(),
          segments: result.segments.map((s) => ({
            id: s.id,
            start: s.start,
            end: s.end,
            text: s.text,
            words: s.words as
              | { start: number; end: number; word: string }[]
              | undefined,
          })),
        });
        language = language || result.language || null;
      } else {
        const result = await transcribeApi(
          input.config,
          { audioPath: chunk.path },
          signal,
        );
        results.push({ start: chunk.start, end: chunk.end, text: result.text });
      }
    }
    const merged = mergeChunks(results, input.engine, language);
    return { ...merged, elapsedMs: Date.now() - started };
  }

  return { runFullTranscription };
}
