import type { JobRecord } from "../../../contracts/types.ts";
import { planFullWindows } from "./full-plan.ts";
import type { AnalysisExecutionPorts } from "./ports.ts";
import { persistTranscript } from "./transcript.ts";
export function createAnalysisExecutor(ports: AnalysisExecutionPorts) {
  const {
    store,
    configForRole,
    transcribe: runFullTranscription,
    signal,
  } = ports;
  const {
    acquireVideo,
    probeVideo,
    extractFramesAt,
    extractOpening,
    mediaVersionOf,
    mediaUrl,
    transcribeCached,
  } = ports.media;
  const { analyzeHook, analyzeFullVideo } = ports.models;
  const shutdown = { signal };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  async function refreshMedia(videoId: string) {
    const request = store.requestMediaRefresh(videoId);
    const started = Date.now();
    while (!ports.isStopping() && Date.now() - started < 35000) {
      const state = store.getMediaRefresh(request.id);
      if (state?.status === "completed") return state.record;
      if (state?.status === "failed") return null;
      await sleep(700);
    }
    return null;
  }

  function stageReporter(job: JobRecord) {
    const timings: Record<string, number> = {};
    let stageStart = Date.now();
    let currentStage = "acquiring";
    const heartbeat = setInterval(() => {
      try {
        store.updateJob(
          job.id,
          { leaseUntil: Date.now() + 60000 },
          job.attempt,
        );
      } catch {
        /* Next iteration will report the task error. */
      }
    }, 15000);
    const stage = (name: string, progress: number, artifacts?: any) => {
      shutdown.signal.throwIfAborted();
      timings[currentStage] = Date.now() - stageStart;
      stageStart = Date.now();
      currentStage = name;
      store.updateJob(
        job.id,
        {
          stage: name,
          progress,
          ...(artifacts ? { artifacts } : {}),
          leaseUntil: Date.now() + 60000,
        },
        job.attempt,
      );
    };
    const finish = () => clearInterval(heartbeat);
    const snapshot = () => ({
      ...timings,
      [currentStage]: Date.now() - stageStart,
    });
    return { stage, finish, snapshot };
  }

  async function executeHook(job: JobRecord) {
    const started = Date.now();
    const { stage, finish, snapshot } = stageReporter(job);
    try {
      const config = configForRole("vision");
      if (!config.baseUrl || !config.model)
        throw new Error(
          "请先在模型设置中填写 API 地址与模型名称，再重试分析。",
        );
      const video = store.getVideo(job.videoId);
      if (!video) throw new Error("视频记录已不存在。");
      if (video.isImage) throw new Error("当前版本暂不支持图集分析。");
      stage("acquiring", 5);
      const source = await acquireVideo(
        store.dataDir,
        video,
        () => refreshMedia(video.id),
        shutdown.signal,
      );
      stage("extracting", 20);
      const media = await extractOpening(
        store.dataDir,
        source,
        video.id,
        job.id,
        job.windowSeconds,
      );
      store.setVideoMediaMetadata(video.id, { coverUrl: media.frames[0]?.url });
      const artifacts: any = {
        videoUrl: media.videoUrl,
        openingUrl: media.openingUrl,
        audioUrl: media.audioUrl,
        frames: media.frames.map(({ id, time, url }: any) => ({
          id,
          time,
          url,
        })),
        transcript: [],
        missingAudio: !media.hasAudio,
        sourceDuration: media.duration,
        windowSeconds: job.windowSeconds,
        actualSeconds: media.duration,
        stageTimings: { ...snapshot() },
        cache: { media: media.cacheHit, asr: false },
      };
      stage("transcribing", 45, artifacts);
      if (media.audioPath) {
        try {
          const result = await transcribeCached(
            media.audioPath,
            media.duration,
          );
          artifacts.transcript = result.segments;
          artifacts.cache.asr = result.cacheHit;
          if (!result.segments.length)
            artifacts.asrWarning =
              "语音识别未检出明确口播，报告仅依据画面与可见字幕。";
        } catch (error) {
          artifacts.asrWarning = `语音识别未完成：${error instanceof Error ? error.message : "未知错误"} 本次仅分析画面与可见字幕。`;
        }
      }
      stage("analyzing", 65, artifacts);
      const answer = await analyzeHook(
        config,
        {
          windowSeconds: media.duration,
          videoTitle: video.title,
          frames: media.frames,
          transcript: artifacts.transcript,
          missingAudio: artifacts.missingAudio,
          asrWarning: artifacts.asrWarning,
        },
        shutdown.signal,
      );
      stage("saving", 95, artifacts);
      artifacts.stageTimings = snapshot();
      store.completeJob(
        job.id,
        { ...answer, artifacts, durationMs: Date.now() - started },
        job.attempt,
      );
    } catch (error) {
      if (!ports.isStopping())
        store.failJob(
          job.id,
          error instanceof Error
            ? error.message
            : "分析失败，请检查本机环境与模型配置。",
          job.attempt,
        );
    } finally {
      finish();
    }
  }

  async function executeTranscript(job: JobRecord) {
    const started = Date.now();
    const { stage, finish, snapshot } = stageReporter(job);
    try {
      const video = store.getVideo(job.videoId);
      if (!video) throw new Error("视频记录已不存在。");
      if (video.isImage) throw new Error("图集暂不支持转写。");
      const binding = store.getRoleBinding("asr");
      const engine: "local" | "api" =
        job.artifacts?.asrEngine === "api"
          ? "api"
          : job.artifacts?.asrEngine === "local"
            ? "local"
            : binding?.kind === "api"
              ? "api"
              : "local";
      const resolved =
        engine === "api"
          ? { config: configForRole("asr") }
          : {
              kind: "local",
              config: { baseUrl: "", model: "", apiKey: "", timeoutMs: 90000 },
            };
      stage("acquiring", 5);
      const source = await acquireVideo(
        store.dataDir,
        video,
        () => refreshMedia(video.id),
        shutdown.signal,
      );
      stage("audio", 20, { videoUrl: mediaUrl(store.dataDir, source) });
      const mediaVersion = await mediaVersionOf(source);
      const result = await runFullTranscription(
        store,
        {
          dataDir: store.dataDir,
          videoId: video.id,
          source,
          engine,
          config: resolved.config as any,
        },
        (name, progress, artifacts) => stage(name, progress, artifacts),
        shutdown.signal,
      );
      stage("saving", 95);
      const transcript = persistTranscript(
        store,
        video.id,
        mediaVersion,
        result,
        engine === "api" ? "api_asr" : "local_asr",
      );
      const artifacts = {
        videoUrl: mediaUrl(store.dataDir, source),
        asrEngine: engine,
        transcriptVersionId: transcript.id,
        transcriptVersion: transcript.version,
        timing: transcript.timing,
        timingSource: transcript.timingSource,
        language: transcript.language,
        segmentCount: transcript.segments.length,
        textLength: transcript.text.length,
        stageTimings: snapshot(),
        elapsedMs: result.elapsedMs,
      };
      store.updateJob(
        job.id,
        { stage: "saving", progress: 95, artifacts },
        job.attempt,
      );
      store.completeTranscriptJob(
        job.id,
        { transcriptId: transcript.id },
        job.attempt,
      );
    } catch (error) {
      if (!ports.isStopping())
        store.failJob(
          job.id,
          error instanceof Error ? error.message : "全文转写失败。",
          job.attempt,
        );
    } finally {
      finish();
    }
  }

  async function executeFull(job: JobRecord) {
    const started = Date.now();
    const { stage, finish, snapshot } = stageReporter(job);
    try {
      const config = configForRole("vision");
      if (!config.baseUrl || !config.model)
        throw new Error("请先在模型设置中配置图文分析模型。");
      const video = store.getVideo(job.videoId);
      if (!video) throw new Error("视频记录已不存在。");
      if (video.isImage) throw new Error("图集暂不支持全片分析。");
      stage("acquiring", 5);
      const source = await acquireVideo(
        store.dataDir,
        video,
        () => refreshMedia(video.id),
        shutdown.signal,
      );
      store.setVideoMediaMetadata(video.id, {});
      const mediaVersion = await mediaVersionOf(source);
      const artifacts: any = {
        videoUrl: mediaUrl(store.dataDir, source),
        frames: [],
        transcript: [],
        mode: "full",
        stageTimings: { ...snapshot() },
      };
      // 转写：优先复用同媒体版本的已有版本；没有则自动补齐（按 ASR 用途绑定，失败不换供应商）。
      let transcript = store.latestTranscript(video.id);
      if (!transcript || transcript.mediaVersion !== mediaVersion) {
        stage("transcribing", 15, artifacts);
        const binding = store.getRoleBinding("asr");
        const engine: "local" | "api" =
          binding?.kind === "api" ? "api" : "local";
        const resolved =
          engine === "api"
            ? { config: configForRole("asr") }
            : {
                kind: "local",
                config: {
                  baseUrl: "",
                  model: "",
                  apiKey: "",
                  timeoutMs: 90000,
                },
              };
        const result = await runFullTranscription(
          store,
          {
            dataDir: store.dataDir,
            videoId: video.id,
            source,
            engine,
            config: resolved.config as any,
          },
          (name, progress, extra) =>
            stage(name, progress, { ...extra, mode: "full" }),
          shutdown.signal,
        );
        transcript = persistTranscript(
          store,
          video.id,
          mediaVersion,
          result,
          engine === "api" ? "api_asr" : "local_asr",
        );
        artifacts.transcriptVersionId = transcript.id;
        artifacts.transcriptVersion = transcript.version;
        artifacts.transcriptSource = transcript.source;
      } else {
        artifacts.transcriptVersionId = transcript.id;
        artifacts.transcriptVersion = transcript.version;
        artifacts.transcriptSource = transcript.source;
        artifacts.transcriptReused = true;
      }
      stage("segmenting", 30, artifacts);
      const timingPrecision = transcript.timing;
      const segments = transcript.segments;
      const actualDuration = (await probeVideo(source)).duration;
      const windows = planFullWindows(actualDuration, segments);
      const checkpointIdentity = JSON.stringify([
        mediaVersion,
        transcript.id,
        config.baseUrl,
        config.model,
        "full-v2",
      ]);
      const priorWindows =
        job.artifacts.fullCheckpointIdentity === checkpointIdentity
          ? job.artifacts.fullWindowResults || {}
          : {};
      artifacts.fullCheckpointIdentity = checkpointIdentity;
      artifacts.fullWindowResults = priorWindows;
      let truncated = false;
      stage("frames", 50, artifacts);
      const allTimes: number[] = [];
      for (const window of windows) {
        const times: number[] = window.times;
        allTimes.push(...times);
      }
      const frames = await extractFramesAt(
        store.dataDir,
        source,
        video.id,
        allTimes,
        "g",
      );
      let cursor = 0;
      for (const window of windows) {
        window.frames = frames.slice(cursor, cursor + window.times.length);
        cursor += window.frames.length;
      }
      artifacts.frames = frames.map(({ id, time, url }) => ({ id, time, url }));
      artifacts.transcript = segments.map(({ id, start, end, text }) => ({
        id,
        start,
        end,
        text,
      }));
      stage("analyzing", 65, artifacts);
      const answer = await analyzeFullVideo(
        config,
        {
          videoTitle: video.title,
          duration: actualDuration,
          timingPrecision,
          windows: windows.map((window) => ({
            index: window.index,
            start: window.start,
            end: window.end,
            segments: window.segments,
            frames: window.frames,
          })),
          truncated,
          checkpoint: {
            completed: priorWindows,
            save: (index: number, result: any) => {
              artifacts.fullWindowResults = {
                ...(artifacts.fullWindowResults || priorWindows),
                [index]: result,
              };
              stage(
                "analyzing",
                65 +
                  Math.round(
                    (Object.keys(artifacts.fullWindowResults).length /
                      windows.length) *
                      25,
                  ),
                artifacts,
              );
            },
          },
        },
        shutdown.signal,
      );
      stage("saving", 95, artifacts);
      artifacts.stageTimings = snapshot();
      artifacts.observedRange = answer.report.observedRange || {
        start: windows[0]?.start ?? 0,
        end: windows[windows.length - 1]?.end ?? 0,
      };
      store.completeFullJob(
        job.id,
        {
          ...answer,
          artifacts,
          transcriptVersionId: transcript.id,
          durationMs: Date.now() - started,
        },
        job.attempt,
      );
    } catch (error) {
      if (!ports.isStopping())
        store.failJob(
          job.id,
          error instanceof Error ? error.message : "全片分析失败。",
          job.attempt,
        );
    } finally {
      finish();
    }
  }

  async function execute(job: JobRecord) {
    if (job.mode === "transcript") await executeTranscript(job);
    else if (job.mode === "full") await executeFull(job);
    else await executeHook(job);
  }

  return { execute };
}
