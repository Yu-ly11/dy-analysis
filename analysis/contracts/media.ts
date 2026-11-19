import type { FrameInput, Transcript } from "./analysis.ts";
export interface OpeningMedia {
  source: string;
  opening: string;
  audioPath: string | null;
  frames: FrameInput[];
  hasAudio: boolean;
  duration: number;
  windowSeconds: number;
  videoUrl: string;
  openingUrl: string;
  audioUrl: string | null;
  cacheHit: boolean;
}
export interface CachedTranscription {
  segments: Transcript[];
  elapsedMs: number;
  language?: string;
  cacheHit: boolean;
}
export interface FullAudio {
  audioPath: string | null;
  duration: number;
  hasAudio: boolean;
  cacheHit: boolean;
  url: string | null;
  version?: string;
}
export interface MediaPort {
  acquireVideo(
    dataDir: string,
    video: any,
    refresh?: () => Promise<any>,
    signal?: AbortSignal,
  ): Promise<string>;
  probeVideo(
    source: string,
  ): Promise<{
    duration: number;
    width: number;
    height: number;
    hasAudio: boolean;
  }>;
  extractFramesAt(
    dataDir: string,
    source: string,
    videoId: string,
    times: number[],
    prefix?: string,
  ): Promise<FrameInput[]>;
  extractOpening(
    dataDir: string,
    source: string,
    videoId: string,
    jobId: string,
    windowSeconds?: number,
  ): Promise<OpeningMedia>;
  mediaVersionOf(source: string): Promise<string>;
  mediaUrl(dataDir: string, file: string): string;
  transcribeCached(
    audioPath: string,
    windowSeconds?: number,
  ): Promise<CachedTranscription>;
  extractFullAudio(
    dataDir: string,
    source: string,
    videoId: string,
  ): Promise<FullAudio>;
  chunkAudio(
    dataDir: string,
    audioPath: string,
    videoId: string,
    chunkSeconds?: number,
  ): Promise<{
    chunks: { path: string; start: number; end: number }[];
    duration: number;
  }>;
}
export interface LocalAsrPort {
  request(
    audioPath: string,
    windowSeconds?: number,
    timeoutMs?: number,
  ): Promise<{ segments: Transcript[]; elapsedMs: number; language?: string }>;
}
