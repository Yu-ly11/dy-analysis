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
import { Cover, Empty, ErrorBanner, Loading } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { Analysis, Artifacts, Video } from "../../shared/types";
import { WindowPicker } from "./window";
import { RemixScriptModal } from "../scripts/remix-modal";

function MediaEvidence({
  artifacts,
  video,
  seekTime,
  seekNonce,
  onSeek,
}: {
  artifacts: Artifacts;
  video: Video;
  seekTime: number;
  seekNonce: number;
  onSeek: (time: number) => void;
}) {
  const range = artifacts.actualSeconds ?? artifacts.sourceDuration ?? 3;
  const player = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [mediaError, setMediaError] = useState("");
  const frames = artifacts.frames || [];
  const transcript = artifacts.transcript || [];
  const source = artifacts.openingUrl || artifacts.videoUrl;
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const seek = () => {
      video.currentTime = Math.max(
        0,
        Math.min(seekTime, Math.max(0, range - 0.01)),
      );
      video.pause();
      setTime(video.currentTime);
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener("loadedmetadata", seek, { once: true });
    return () => video.removeEventListener("loadedmetadata", seek);
  }, [seekTime, seekNonce, source]);
  useEffect(() => setMediaError(""), [source]);
  return (
    <section className="media-column" aria-label="视频与证据素材">
      <div className="player">
        {source ? (
          <video
            key={source}
            ref={player}
            id="opening-video"
            controls
            playsInline
            preload="metadata"
            src={source}
            poster={frames[0]?.url || video.coverUrl}
            aria-label={`${video.title}的开头片段`}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
            onError={() =>
              setMediaError("片段暂时无法播放，请刷新后重试或重新分析。")
            }
          />
        ) : (
          <Cover url={video.coverUrl} alt={video.title} />
        )}
        <span className="player-caption">
          开头片段 · 0–{range.toFixed(1)} 秒
        </span>
      </div>
      {mediaError && <ErrorBanner error={mediaError} />}
      <div className="timeline-panel">
        <div className="section-title">
          开头素材<small>点击画面或台词，定位时间</small>
        </div>
        <div className="ruler">
          {[0, 1, 2, 3].map((i) => (
            <span key={i}>{((range * i) / 3).toFixed(1)} 秒</span>
          ))}
        </div>
        {frames.length ? (
          <div
            className="frames"
            style={{
              gridTemplateColumns: `repeat(${Math.min(6, frames.length)},minmax(0,1fr))`,
            }}
          >
            {frames.map((frame, index) => {
              const nextTime = frames[index + 1]?.time ?? range;
              return (
                <button
                  key={frame.id}
                  className={`frame ${time >= frame.time && time < nextTime ? "active" : ""}`}
                  onClick={() => onSeek(frame.time)}
                  aria-label={`定位到第 ${frame.time.toFixed(1)} 秒`}
                >
                  <img
                    src={frame.url}
                    alt={`${frame.time.toFixed(1)}秒处的关键帧`}
                  />
                  <span>{frame.time.toFixed(1)}s</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="field-help">没有可用的关键帧。</p>
        )}
        <div className="time-track" aria-hidden="true">
          <span
            style={{
              width: `${Math.min(100, Math.max(0, (time / range) * 100))}%`,
            }}
          />
        </div>
        <div className="transcript-list">
          {transcript.length ? (
            transcript.map((segment) => (
              <button
                key={segment.id}
                className="transcript-row"
                onClick={() => onSeek(segment.start)}
              >
                <span>
                  {segment.start.toFixed(1)}–{segment.end.toFixed(1)}s
                </span>
                <p>{segment.text}</p>
              </button>
            ))
          ) : (
            <p className="field-help no-transcript">
              {artifacts.missingAudio
                ? "这条视频没有音轨。"
                : "未识别到可用口播，报告以实际画面为依据。"}
            </p>
          )}
        </div>
        {transcript.length > 0 && (
          <p className="field-help">
            自动语音转写可能有错字，不是画面字幕；时间戳为模型估计。
          </p>
        )}
        {artifacts.asrWarning && (
          <p className="warning-note">{artifacts.asrWarning}</p>
        )}
      </div>
    </section>
  );
}
export function Detail({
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
  const history = useResource<{ items: Analysis[] }>(
    `/api/videos/${encodeURIComponent(videoId)}/analyses`,
  );
  const [selectedId, setSelectedId] = useState(initialAnalysisId || "");
  const analysisId = selectedId || history.data?.items[0]?.id;
  const analysis = useResource<Analysis>(
    analysisId ? `/api/analyses/${encodeURIComponent(analysisId)}` : null,
  );
  const [seekTime, setSeekTime] = useState(0);
  const [seekNonce, setSeekNonce] = useState(0);
  const [windowSeconds, setWindowSeconds] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showRemix, setShowRemix] = useState(false);
  const report = analysis.data?.report;
  useEffect(() => {
    setSelectedId(initialAnalysisId || "");
    setSeekTime(0);
    setSeekNonce((nonce) => nonce + 1);
    setError("");
  }, [videoId, initialAnalysisId]);
  useEffect(() => {
    setSeekTime(0);
    setSeekNonce((nonce) => nonce + 1);
  }, [analysisId]);
  function seek(time: number) {
    setSeekTime(time);
    setSeekNonce((nonce) => nonce + 1);
  }
  async function reanalyze() {
    setBusy(true);
    setError("");
    try {
      const batch = await api<{ batchId: string }>("/api/analysis", {
        method: "POST",
        body: JSON.stringify({ videoIds: [videoId], windowSeconds }),
      });
      refresh();
      notify("新分析已加入队列，已有版本仍然保留。");
      go(`tasks/${encodeURIComponent(batch.batchId)}`);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  const v = video.data;
  const versions = history.data?.items || [];
  const loading =
    (video.loading && !v) ||
    (history.loading && !history.data) ||
    (analysis.loading && !analysis.data && !!analysisId);
  const running = v && ["running", "queued"].includes(v.status);
  return (
    <>
      <button className="back-button" onClick={() => goBack("library")}>
        <Icon name="back" />
        {getBackLabel("library")}
      </button>
      <div className="page-heading detail-heading">
        <div>
          <h1>{v?.title || "视频分析"}</h1>
          <div className="detail-meta">
            <span>{v?.authorName || "本地视频"}</span>
            <span>采集于 {date(v?.collectedAt)}</span>
            <span className="subtle-tag">
              开头钩子分析
              {analysis.data
                ? ` · 请求前${analysis.data.artifacts.windowSeconds ?? 3}秒`
                : ""}
            </span>
          </div>
        </div>
        <div className="heading-actions">
          <WindowPicker value={windowSeconds} onChange={setWindowSeconds} />
          <button
            className="btn"
            disabled={busy || !v || v.isImage || running}
            onClick={() => void reanalyze()}
          >
            <Icon name="refresh" />
            {busy
              ? "正在创建任务"
              : running
                ? "正在分析"
                : analysisId
                  ? "重新分析"
                  : "分析开头"}
          </button>
          <button
            className="btn primary"
            disabled={!v || v.isImage}
            onClick={() => setShowRemix(true)}
            title="基于当前视频爆款钩子，仿写分镜脚本"
          >
            <Icon name="spark" />
            仿写分镜
          </button>
        </div>
      </div>
      <ErrorBanner
        error={error || video.error || history.error || analysis.error}
      />
      {loading ? (
        <Loading text="正在读取分析与历史素材……" />
      ) : !v ? (
        <Empty title="找不到这条视频">
          <p>请返回视频库确认素材是否已同步。</p>
          <button className="btn" onClick={() => go("library")}>
            返回视频库
          </button>
        </Empty>
      ) : !analysis.data || !report ? (
        <Empty
          title={v.isImage ? "第一版暂不分析图集" : "这条视频还没有完成的分析"}
        >
          {running ? (
            <>
              <p>任务正在处理，完成后即可查看报告和依据。</p>
              <button className="btn primary" onClick={() => go("tasks")}>
                查看处理进度
              </button>
            </>
          ) : (
            !v.isImage && (
              <>
                <p>分析将按需获取视频，提取开头画面与口播。</p>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void reanalyze()}
                >
                  分析开头
                </button>
              </>
            )
          )}
        </Empty>
      ) : (
        <div className="detail-layout">
          <MediaEvidence
            artifacts={analysis.data.artifacts || {}}
            video={v}
            seekTime={seekTime}
            seekNonce={seekNonce}
            onSeek={seek}
          />
          <article className="report">
            <div className="report-top">
              <h2>开头分析</h2>
              <select
                className="version-select"
                value={analysisId}
                aria-label="分析历史版本"
                onChange={(event) => {
                  setSelectedId(event.target.value);
                  setSeekTime(0);
                }}
              >
                <>
                  {versions.map((version) => (
                    <option key={version.id} value={version.id}>
                      版本 {version.version} · {date(version.createdAt)}
                    </option>
                  ))}
                </>
              </select>
            </div>
            <div className="report-lead">
              <div className="hook-chips">
                {report.hookTypes?.length ? (
                  report.hookTypes.map((type) => (
                    <span className="hook-chip" key={type}>
                      {type}
                    </span>
                  ))
                ) : (
                  <span className="hook-chip neutral">没有明显钩子</span>
                )}
              </div>
              {!analysis.data.promptVersion.includes("v4-variable-window") && (
                <p className="warning-note">
                  这是旧版分析规则生成的历史报告。新版会区分观察事实与机制，并限制无依据建议；可重新分析生成新版。
                </p>
              )}
              <div className="hook-chips">
                {report.hookSpans?.map((span, index) => (
                  <button
                    className="time-link"
                    key={index}
                    onClick={() => seek(span.start)}
                  >
                    钩子约 {span.start.toFixed(1)}–{span.end.toFixed(1)}s
                  </button>
                ))}
              </div>
              <h3>{report.headline || "开头分析结论"}</h3>
              <p>{report.summary}</p>
            </div>
            <section className="report-section">
              <h3>判断依据</h3>
              {report.evidence?.length ? (
                report.evidence.map((evidence) => (
                  <div key={evidence.id} className="evidence">
                    <div className="evidence-head">
                      <button
                        className="time-link"
                        onClick={() => seek(evidence.time)}
                        aria-label={`查看${evidence.time.toFixed(1)}秒的依据：${evidence.title}`}
                      >
                        <Icon name="play" />
                        {evidence.time.toFixed(1)} 秒
                      </button>
                      <strong>{evidence.title}</strong>
                      <span className="evidence-kind">
                        {
                          {
                            visual: "画面",
                            speech: "转写语义",
                            text: "画面文字",
                          }[evidence.kind]
                        }
                      </span>
                    </div>
                    <div>
                      {evidence.observation && evidence.mechanism ? (
                        <>
                          <p>
                            <strong>观察：</strong>
                            {evidence.observation}
                          </p>
                          <p>
                            <strong>解释：</strong>
                            {evidence.mechanism}
                          </p>
                        </>
                      ) : (
                        <p>{evidence.description}</p>
                      )}
                    </div>
                    <div className="evidence-sources">
                      {evidence.frameIds?.map((id) => {
                        const frame = analysis.data!.artifacts.frames?.find(
                          (item) => item.id === id,
                        );
                        return frame ? (
                          <button key={id} onClick={() => seek(frame.time)}>
                            关键帧 {frame.time.toFixed(1)}s
                          </button>
                        ) : null;
                      })}
                      {evidence.transcriptIds?.map((id) => {
                        const transcript =
                          analysis.data!.artifacts.transcript?.find(
                            (item) => item.id === id,
                          );
                        return transcript ? (
                          <button
                            key={id}
                            onClick={() => seek(transcript.start)}
                          >
                            口播 {transcript.start.toFixed(1)}s
                          </button>
                        ) : null;
                      })}
                    </div>
                  </div>
                ))
              ) : (
                <p>模型没有提供可引用的具体依据，请结合素材谨慎判断。</p>
              )}
            </section>
            <section className="report-section">
              <h3>画面与语言怎样配合</h3>
              <p>{report.coordination || "没有足够证据判断配合关系。"}</p>
            </section>
            <section className="report-section">
              <h3>可借鉴的结构</h3>
              {report.takeaways?.length ? (
                <ul className="takeaway-list">
                  {report.takeaways.map((takeaway, index) => (
                    <li key={index}>
                      {takeaway}
                      {analysis.data?.report.transferablePatterns?.[
                        index
                      ]?.evidenceIds.map((id) => {
                        const source = report.evidence.find((e) => e.id === id);
                        return source ? (
                          <button
                            className="time-link"
                            key={id}
                            onClick={() => seek(source.time)}
                          >
                            依据 {source.time.toFixed(1)}s
                          </button>
                        ) : null;
                      })}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>当前没有提炼出明确可借鉴的方法。</p>
              )}
            </section>
            {!!report.limitations?.length && (
              <section className="report-section limitations">
                <h3>本次不确定项</h3>
                <ul>
                  {report.limitations.map((limitation, index) => (
                    <li key={index}>{limitation}</li>
                  ))}
                </ul>
              </section>
            )}
            <footer className="report-foot">
              {analysis.data.model} · 分析规则 {analysis.data.promptVersion}
              <br />
              版本 {analysis.data.version} · {date(analysis.data.createdAt)}
              {analysis.data.durationMs
                ? ` · 本次处理 ${(analysis.data.durationMs / 1000).toFixed(1)} 秒`
                : ""}
              <br />
              基于离散画面与自动转写；未输入原始音频，不能判断音乐、语气或实际传播效果。
            </footer>
          </article>
        </div>
      )}
      {showRemix && v && (
        <RemixScriptModal video={v} onClose={() => setShowRemix(false)} />
      )}
    </>
  );
}
