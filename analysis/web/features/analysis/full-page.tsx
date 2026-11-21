import { useEffect, useRef, useState } from "react";
import {
  date,
  getBackLabel,
  go,
  goBack,
  useResource,
  useWorkbench,
} from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Empty, ErrorBanner, Loading } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type {
  FullAnalysis,
  TranscriptVersion,
  Video,
} from "../../shared/types";
import { RemixScriptModal } from "../scripts/remix-modal";

const precisionLabel = {
  none: "无时间",
  chunk: "分块级",
  segment: "句级",
  word: "词级",
} as Record<string, string>;

function StructureReport({
  analysis,
  video,
  onSeek,
}: {
  analysis: FullAnalysis;
  video: Video;
  onSeek: (time: number) => void;
}) {
  const report = analysis.report;
  const artifacts = analysis.artifacts as {
    frames?: { id: string; time: number; url: string }[];
    transcript?: { id: string; start?: number; end?: number; text: string }[];
    transcriptVersion?: number;
    transcriptSource?: string;
    transcriptReused?: boolean;
    observedRange?: { start: number; end: number };
  };
  const frames = artifacts.frames || [];
  const [activeSegment, setActiveSegment] = useState<string>();
  return (
    <article className="report full-report">
      <div className="report-top">
        <h2>全片结构分析</h2>
        <span className="subtle-tag">v{analysis.version}</span>
        <span className="subtle-tag">{report.overview.contentType}</span>
        {typeof artifacts.transcriptVersion === "number" && (
          <span className="subtle-tag">
            文案v{artifacts.transcriptVersion}
            {artifacts.transcriptReused ? " · 已复用" : ""}
          </span>
        )}
      </div>
      <div className="report-lead">
        <p className="report-summary">
          <strong>{report.overview.topic}</strong> ·{" "}
          {report.overview.organization}
        </p>
        <p className="field-help">{report.structureSummary}</p>
      </div>
      {report.segments[0] && (
        <div className="opening-feature-card">
          <div className="opening-feature-head">
            <span className="opening-feature-badge">
              <Icon name="spark" /> 开篇抓人分析（前{" "}
              {report.segments[0].end !== undefined
                ? report.segments[0].end.toFixed(0)
                : "N"}{" "}
              秒）
            </span>
            <span className="subtle-tag">{report.segments[0].role}</span>
          </div>
          <div className="opening-feature-body">
            <p>
              <strong>开头观察：</strong>
              {report.segments[0].observation}
            </p>
            <p>
              <strong>吸睛作用：</strong>
              {report.segments[0].interpretation}
            </p>
          </div>
          {report.segments[0].start !== undefined && (
            <button
              className="time-link"
              onClick={() => onSeek(report.segments[0].start!)}
            >
              <Icon name="play" /> 查看开头片段 (
              {report.segments[0].start.toFixed(1)}–
              {(report.segments[0].end ?? 0).toFixed(1)}s)
            </button>
          )}
        </div>
      )}
      <div className="form-actions">
        <button
          className="btn small"
          onClick={(e) =>
            e.currentTarget
              .closest("article")
              ?.querySelectorAll("details")
              .forEach((d) => (d.open = true))
          }
        >
          全部展开
        </button>
        <button
          className="btn small"
          onClick={(e) =>
            e.currentTarget
              .closest("article")
              ?.querySelectorAll("details")
              .forEach((d) => (d.open = false))
          }
        >
          全部收起
        </button>
        <button
          className="btn small"
          onClick={() =>
            go(
              `transcript/${encodeURIComponent(video.id)}/${encodeURIComponent(analysis.transcriptVersionId || "")}`,
            )
          }
        >
          查看完整文案
        </button>
      </div>
      <div className="full-segments">
        {report.segments.map((segment) => (
          <details
            id={`full-segment-${segment.id}`}
            key={segment.id}
            className={`full-segment ${activeSegment === segment.id ? "active" : ""}`}
            onMouseEnter={() => setActiveSegment(segment.id)}
            onMouseLeave={() => setActiveSegment(undefined)}
          >
            <summary className="segment-head">
              <span className="segment-role">{segment.role}</span>
              {segment.start !== undefined && segment.end !== undefined ? (
                <span className="segment-time">
                  {segment.start.toFixed(1)}–{segment.end.toFixed(1)}s ·{" "}
                  {precisionLabel[segment.timingPrecision]}
                </span>
              ) : (
                <span className="segment-time">
                  {precisionLabel[segment.timingPrecision]}
                </span>
              )}
            </summary>
            {segment.start !== undefined && (
              <button
                className="time-link"
                onClick={() => onSeek(segment.start!)}
              >
                定位片段
              </button>
            )}
            <p className="segment-text">
              <strong>观察：</strong>
              {segment.observation}
            </p>
            <p className="segment-text">
              <strong>作用：</strong>
              {segment.interpretation}
            </p>
            {!!(segment.frameRefs.length || segment.transcriptRefs.length) && (
              <div className="segment-refs">
                {segment.frameRefs.length > 0 && (
                  <span className="subtle-tag">
                    画面依据 {segment.frameRefs.length} 帧
                  </span>
                )}
                {segment.transcriptRefs.length > 0 && (
                  <span className="subtle-tag">
                    台词依据 {segment.transcriptRefs.length} 段
                  </span>
                )}
              </div>
            )}
            <div className="frames">
              {frames
                .filter((f) => segment.frameRefs.includes(f.id))
                .map((f) => (
                  <button
                    key={f.id}
                    className="frame"
                    onClick={() => onSeek(f.time)}
                  >
                    <img src={f.url} alt={`关键帧${f.time.toFixed(1)}秒`} />
                    <span>{f.time.toFixed(1)}s</span>
                  </button>
                ))}
            </div>
          </details>
        ))}
      </div>
      <div className="report-block">
        <h3>衔接与转折</h3>
        {report.transitions.length ? (
          <ul className="simple-list">
            {report.transitions.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="field-help">模型没有给出衔接观察。</p>
        )}
      </div>
      <div className="report-block">
        <h3>结尾</h3>
        <p className="report-summary">{report.ending}</p>
      </div>
      <div className="report-block">
        <h3>可借鉴结构</h3>
        {report.reusablePatterns.length ? (
          <ul className="simple-list">
            {report.reusablePatterns.map((pattern, index) => (
              <li key={index}>
                <Icon name="spark" />
                {pattern.text}
              </li>
            ))}
          </ul>
        ) : (
          <p className="field-help">没有提炼出可借鉴结构。</p>
        )}
      </div>
      {!!report.uncertainties.length && (
        <div className="report-block">
          <h3>不确定项</h3>
          <ul className="simple-list">
            {report.uncertainties.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <details className="report-block">
        <summary>全部代表帧</summary>
        {frames.length ? (
          <div className="frames">
            {frames.map((frame) => (
              <button
                key={frame.id}
                className="frame"
                onClick={() => onSeek(frame.time)}
              >
                <img src={frame.url} alt={`${frame.time.toFixed(1)}秒代表帧`} />
                <span>{frame.time.toFixed(1)}s</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="field-help">没有代表帧。</p>
        )}
      </details>
      <p className="field-help">
        段落作用为开放文本，不强制套用固定营销步骤。产品效果只写“视频宣称……”，不视为已验证事实；没有原始音频时不评价音乐、音色与情绪。
      </p>
    </article>
  );
}

export function FullDetail({
  videoId,
  initialAnalysisId,
}: {
  videoId: string;
  initialAnalysisId?: string;
}) {
  const { refresh, notify } = useWorkbench();
  const video = useResource<Video>(
    `/api/videos/${encodeURIComponent(videoId)}`,
  );
  const history = useResource<{ items: FullAnalysis[] }>(
    `/api/videos/${encodeURIComponent(videoId)}/full-analyses`,
  );
  const [selectedId, setSelectedId] = useState(initialAnalysisId || "");
  const [seekTime, setSeekTime] = useState(0);
  const [seekNonce, setSeekNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showRemix, setShowRemix] = useState(false);
  const playerRef = useRef<HTMLVideoElement>(null);
  const versions = history.data?.items || [];
  const analysisId = selectedId || versions[0]?.id;
  const analysis = useResource<FullAnalysis>(
    analysisId ? `/api/full-analyses/${encodeURIComponent(analysisId)}` : null,
  );
  const transcripts = useResource<{
    items: TranscriptVersion[];
    latestVersion: number | null;
  }>(`/api/videos/${encodeURIComponent(videoId)}/transcripts`);
  useEffect(() => {
    setSelectedId(initialAnalysisId || "");
    setSeekTime(0);
  }, [videoId, initialAnalysisId]);
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const seek = () => {
      player.currentTime = Math.max(
        0,
        Math.min(seekTime, Math.max(0, (player.duration || 1) - 0.05)),
      );
      player.pause();
    };
    if (player.readyState >= 1) seek();
    else player.addEventListener("loadedmetadata", seek, { once: true });
    return () => player.removeEventListener("loadedmetadata", seek);
  }, [seekTime, seekNonce, analysisId]);
  function seek(time: number) {
    setSeekTime(time);
    setSeekNonce((nonce) => nonce + 1);
  }
  async function analyzeFull() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ batchId: string }>("/api/analysis", {
        method: "POST",
        body: JSON.stringify({ videoIds: [videoId], mode: "full" }),
      });
      refresh();
      notify("全片分析已加入队列，旧版本仍然保留。");
      go(`tasks/${encodeURIComponent(result.batchId)}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const v = video.data;
  const artifacts = (analysis.data?.artifacts || {}) as {
    videoUrl?: string;
    frames?: { id: string; time: number; url: string }[];
    transcriptVersion?: number | null;
    transcriptSource?: string;
    transcriptReused?: boolean;
  };
  const latestTranscript = transcripts.data?.latestVersion ?? null;
  const analysisTranscript = artifacts.transcriptVersion ?? null;
  const stale =
    analysisTranscript !== null &&
    latestTranscript !== null &&
    latestTranscript > analysisTranscript;
  const loading =
    (video.loading && !v) ||
    (history.loading && !history.data) ||
    (analysis.loading && !analysis.data && !!analysisId);
  return (
    <>
      <button className="back-button" onClick={() => goBack("library")}>
        <Icon name="back" />
        {getBackLabel("library")}
      </button>
      <div className="page-heading detail-heading">
        <div>
          <h1>{v?.title || "全片结构分析"}</h1>
          <div className="detail-meta">
            <span>{v?.authorName || "本地视频"}</span>
            <span>采集于 {date(v?.collectedAt)}</span>
            <span className="subtle-tag">全片结构分析</span>
          </div>
        </div>
        <div className="heading-actions">
          <button
            className="btn"
            disabled={busy || !v || v.isImage}
            onClick={() => void analyzeFull()}
          >
            <Icon name="refresh" />
            {busy ? "正在创建任务" : "重新分析全片"}
          </button>
          <button
            className="btn primary"
            disabled={!v || v.isImage}
            onClick={() => setShowRemix(true)}
            title="基于当前全片结构，仿写分镜脚本"
          >
            <Icon name="spark" />
            仿写分镜
          </button>
        </div>
      </div>
      {stale && (
        <div className="warning-note">
          <Icon name="info" />
          输入文案已有更新（当前 v{analysisTranscript}，最新 v{latestTranscript}
          ）。旧报告仍引用旧版本，可以重新分析以使用新文案。
        </div>
      )}
      <ErrorBanner
        error={error || video.error || history.error || analysis.error}
      />
      {loading ? (
        <Loading />
      ) : !v ? (
        <Empty title="找不到这条视频">
          <p>请确认素材是否已同步或已被删除。</p>
          <button className="btn" onClick={() => goBack("library")}>
            {getBackLabel("library")}
          </button>
        </Empty>
      ) : !analysis.data ? (
        <Empty title="这条视频还没有全片分析" icon="film">
          {v.isImage ? (
            <p>图集暂不支持全片分析。</p>
          ) : (
            <>
              <p>
                全片分析会按内容分段，观察各段作用、转折与结尾，并关联时间与素材依据。转写会自动补齐。
              </p>
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => void analyzeFull()}
              >
                <Icon name="film" />
                分析全片
              </button>
            </>
          )}
        </Empty>
      ) : (
        <div className="detail-layout">
          <section className="media-column" aria-label="视频与结构时间轴">
            {artifacts.videoUrl ? (
              <div className="player">
                <video
                  key={artifacts.videoUrl}
                  ref={playerRef}
                  controls
                  playsInline
                  preload="metadata"
                  src={artifacts.videoUrl}
                  aria-label={`${v.title}全片`}
                />
                <span className="player-caption">
                  完整视频 · 点击段落或代表帧定位
                </span>
              </div>
            ) : (
              <p className="field-help">没有可播放的本地视频。</p>
            )}
            <div className="timeline-panel">
              <div className="section-title">
                结构时间轴<small>点击定位时间</small>
              </div>
              {analysis.data.report.segments.map((segment) => (
                <button
                  key={segment.id}
                  className="timeline-segment"
                  onClick={() => {
                    const card = document.getElementById(
                      `full-segment-${segment.id}`,
                    ) as HTMLDetailsElement | null;
                    if (card) {
                      card.open = true;
                      card.scrollIntoView({ block: "nearest" });
                    }
                    if (segment.start !== undefined) seek(segment.start);
                  }}
                >
                  <span className="segment-role">{segment.role}</span>
                  {segment.start !== undefined ? (
                    <span>
                      {segment.start.toFixed(0)}s–
                      {segment.end !== undefined
                        ? segment.end.toFixed(0) + "s"
                        : "?"}
                    </span>
                  ) : (
                    <span>{precisionLabel[segment.timingPrecision]}</span>
                  )}
                </button>
              ))}
            </div>
            <div className="version-select-line">
              <span className="field-help">全片分析版本</span>
              <select
                className="version-select"
                value={analysisId}
                onChange={(event) => setSelectedId(event.target.value)}
              >
                {versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    版本 {version.version} · {date(version.createdAt)}
                  </option>
                ))}
              </select>
            </div>
          </section>
          <StructureReport analysis={analysis.data} video={v} onSeek={seek} />
        </div>
      )}
      {showRemix && v && (
        <RemixScriptModal video={v} onClose={() => setShowRemix(false)} />
      )}
    </>
  );
}
