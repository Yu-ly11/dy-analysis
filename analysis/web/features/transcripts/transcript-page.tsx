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
import type { TranscriptVersion, Video } from "../../shared/types";

const timingLabel = {
  none: "无时间信息",
  chunk: "分块定位",
  segment: "句级估计",
  word: "词级估计",
} as Record<string, string>;
const sourceLabel = {
  local_asr: "自动转写 · 本机",
  api_asr: "自动转写 · API",
  human_revision: "人工校正版",
} as Record<string, string>;

function TranscriptViewer({
  version,
  video,
  jobArtifacts,
  onSeek,
  onEdit,
}: {
  version: TranscriptVersion;
  video: Video;
  jobArtifacts: Record<string, unknown>;
  onSeek: (time: number) => void;
  onEdit: () => void;
}) {
  const segments = version.segments || [];
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(version.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  function exportText() {
    const blob = new Blob(
      [
        `${video.title || "未命名视频"}\n作者：${video.authorName || "—"}\n转写版本：v${version.version}（${sourceLabel[version.source]}）\n时间精度：${timingLabel[version.timing]}\n\n${version.text}`,
      ],
      { type: "text/plain;charset=utf-8" },
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${(video.title || "口播稿").slice(0, 40)}-文案v${version.version}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  }
  return (
    <div className="transcript-page">
      <div className="transcript-toolbar">
        <div className="report-top">
          <h2>口播文案</h2>
          <span className="subtle-tag">
            {sourceLabel[version.source] || version.source}
          </span>
          <span className="subtle-tag">v{version.version}</span>
        </div>
        <div className="heading-actions">
          <button className="btn" onClick={copy}>
            <Icon name="copy" />
            {copied ? "已复制" : "复制全文"}
          </button>
          <button className="btn" onClick={exportText}>
            <Icon name="script" />
            导出 TXT
          </button>
          <button className="btn primary" onClick={onEdit}>
            <Icon name="edit" />
            编辑校正版
          </button>
        </div>
      </div>
      <p className="field-help">
        时间精度：{timingLabel[version.timing]}。
        {version.timing === "chunk"
          ? "API 转写只返回全文，时间段为分块定位，不是精确句级时间。"
          : version.timing === "none"
            ? "此版本没有时间信息。"
            : "时间戳为模型估计，不是人工标注真值。"}{" "}
        原始稿不会被改写，编辑会保存为新版本。
      </p>
      {segments.length ? (
        <div className="transcript-segments">
          {segments.map((segment) => (
            <button
              key={segment.id}
              className="transcript-row"
              onClick={() => onSeek(segment.start ?? 0)}
            >
              {segment.start !== undefined && segment.end !== undefined ? (
                <span>
                  {segment.start.toFixed(1)}–{segment.end.toFixed(1)}s
                </span>
              ) : (
                <span>—</span>
              )}
              <p>{segment.text}</p>
            </button>
          ))}
        </div>
      ) : (
        <div className="transcript-segments">
          <p className="transcript-row field-help">
            {version.text || "没有识别到口播文本。"}
          </p>
        </div>
      )}
      {typeof jobArtifacts.asrWarning === "string" &&
        jobArtifacts.asrWarning && (
          <p className="warning-note">{jobArtifacts.asrWarning}</p>
        )}
    </div>
  );
}

function EditRevision({
  version,
  onDone,
}: {
  version: TranscriptVersion;
  onDone: (savedId?: string) => void;
}) {
  const { refresh, notify } = useWorkbench();
  const [text, setText] = useState(version.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true);
    setError("");
    try {
      const lines = text.split("\n");
      const segments =
        lines.length === version.segments.length
          ? version.segments.map((segment, index) => ({
              id: segment.id,
              start: segment.start,
              end: segment.end,
              text: lines[index],
            }))
          : [{ id: "edited", text }];
      const saved = await api<TranscriptVersion>(
        `/api/transcripts/${encodeURIComponent(version.id)}/revisions`,
        { method: "POST", body: JSON.stringify({ text, segments }) },
      );
      refresh();
      notify("人工校正版已保存为新版本，原始稿保持不变。");
      onDone(saved.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="transcript-page">
      <div className="report-top">
        <h2>编辑校正版</h2>
        <span className="subtle-tag">基于 v{version.version}</span>
      </div>
      <p className="field-help">
        校正版会保存为新版本并保留来源关系；旧报告仍关联旧版本，详情页会提示输入已有更新。逐句编辑不会改变原始稿。
      </p>
      <ErrorBanner error={error} />
      <textarea
        className="transcript-editor"
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label="校正文案全文"
      />
      <div className="form-actions">
        <button className="btn" onClick={() => onDone()}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={busy || !text.trim()}
          onClick={() => void save()}
        >
          {busy ? "保存中……" : "保存校正版"}
        </button>
      </div>
    </div>
  );
}

export function TranscriptDetail({
  videoId,
  initialVersionId,
}: {
  videoId: string;
  initialVersionId?: string;
}) {
  const { refresh } = useWorkbench();
  const video = useResource<Video>(
    `/api/videos/${encodeURIComponent(videoId)}`,
  );
  const transcripts = useResource<{
    items: TranscriptVersion[];
    latestVersion: number | null;
  }>(`/api/videos/${encodeURIComponent(videoId)}/transcripts`);
  const [selectedId, setSelectedId] = useState(initialVersionId || "");
  const [editing, setEditing] = useState(false);
  const [seekTime, setSeekTime] = useState(0);
  const [seekNonce, setSeekNonce] = useState(0);
  const audioRef = useRef<HTMLVideoElement>(null);
  const versions = transcripts.data?.items || [];
  const version =
    versions.find((item) => item.id === selectedId) || versions[0];
  const [latestJobId, setLatestJobId] = useState("");
  const job = useResource<{ artifacts: Record<string, unknown> }>(
    latestJobId ? `/api/jobs/${encodeURIComponent(latestJobId)}` : null,
  );
  useEffect(() => {
    if (!transcripts.data) return;
    const latest = versions[0];
    setSelectedId((previous) =>
      versions.some((item) => item.id === previous)
        ? previous
        : latest?.id || "",
    );
  }, [transcripts.data]);
  useEffect(() => {
    if (version && !latestJobId) {
      api<{ items: any[] }>(`/api/batches`)
        .then((value) => {
          for (const batch of value.items) {
            const transcriptJob = batch.jobs.find(
              (jobItem: any) =>
                jobItem.videoId === videoId &&
                (jobItem.artifacts?.videoUrl ||
                  jobItem.artifacts?.fullAudioUrl),
            );
            if (transcriptJob) {
              setLatestJobId(transcriptJob.id);
              break;
            }
          }
        })
        .catch(() => {});
    }
  }, [version, latestJobId, videoId]);
  function seek(time: number) {
    setSeekTime(time);
    setSeekNonce((nonce) => nonce + 1);
  }
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const play = () => {
      audio.currentTime = Math.max(0, seekTime);
      if (seekNonce > 0) void audio.play().catch(() => {});
    };
    if (audio.readyState >= 1) play();
    else audio.addEventListener("loadedmetadata", play, { once: true });
    return () => audio.removeEventListener("loadedmetadata", play);
  }, [seekTime, seekNonce, version?.id, job.data]);
  const v = video.data;
  const loading =
    (video.loading && !v) || (transcripts.loading && !transcripts.data);
  const audioUrl =
    typeof job.data?.artifacts?.videoUrl === "string"
      ? job.data.artifacts.videoUrl
      : v?.localMediaPath
        ? "/media/" + v.localMediaPath
        : null;
  return (
    <>
      <button className="back-button" onClick={() => goBack("library")}>
        <Icon name="back" />
        {getBackLabel("library")}
      </button>
      <div className="page-heading detail-heading">
        <div>
          <h1>{v?.title || "文案详情"}</h1>
          <div className="detail-meta">
            <span>{v?.authorName || "本地视频"}</span>
            <span>采集于 {date(v?.collectedAt)}</span>
            <span className="subtle-tag">文案与全片分析共用转写版本</span>
          </div>
        </div>
        <div className="heading-actions">
          <button className="btn" onClick={refresh}>
            <Icon name="refresh" />
            刷新
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              try {
                const result = await api<{ batchId: string; jobIds: string[] }>(
                  "/api/transcriptions",
                  {
                    method: "POST",
                    body: JSON.stringify({ videoIds: [videoId] }),
                  },
                );
                refresh();
                go(`tasks/${encodeURIComponent(result.batchId)}`);
              } catch (err) {
                window.alert(errorText(err));
              }
            }}
          >
            <Icon name="quote" />
            重新提取全文
          </button>
        </div>
      </div>
      <ErrorBanner error={video.error || transcripts.error || job.error} />
      {loading ? (
        <Loading />
      ) : !v ? (
        <Empty title="找不到这条视频">
          <p>请返回视频库确认素材是否已同步。</p>
          <button className="btn" onClick={() => go("library")}>
            返回视频库
          </button>
        </Empty>
      ) : !version ? (
        <Empty title="还没有提取过全文" icon="quote">
          <p>提取完整口播稿后，可以在这里逐段核对、编辑校正版并导出。</p>
          <button
            className="btn primary"
            onClick={async () => {
              try {
                const result = await api<{ batchId: string }>(
                  "/api/transcriptions",
                  {
                    method: "POST",
                    body: JSON.stringify({ videoIds: [videoId] }),
                  },
                );
                refresh();
                go(`tasks/${encodeURIComponent(result.batchId)}`);
              } catch (err) {
                window.alert(errorText(err));
              }
            }}
          >
            <Icon name="quote" />
            提取全文
          </button>
        </Empty>
      ) : (
        <div className="detail-layout">
          <div className="transcript-page">
            {audioUrl ? (
              <div className="player">
                <video
                  ref={audioRef}
                  playsInline
                  controls
                  preload="metadata"
                  src={audioUrl}
                  aria-label="完整视频"
                />
                <span className="player-caption">
                  完整视频 · 点击台词段落定位播放
                </span>
              </div>
            ) : (
              <p className="field-help">本地视频暂不可用，请重新获取素材。</p>
            )}
            <div className="version-list">
              <div className="section-title">转写版本</div>
              {versions.map((item) => (
                <button
                  key={item.id}
                  className={`version-row ${item.id === version.id ? "active" : ""}`}
                  onClick={() => {
                    setSelectedId(item.id);
                    setEditing(false);
                  }}
                >
                  <span
                    className={`subtle-tag ${item.id === version.id ? "done" : ""}`}
                  >
                    v{item.version}
                  </span>
                  <strong>{sourceLabel[item.source] || item.source}</strong>
                  <small>{date(item.createdAt)}</small>
                </button>
              ))}
            </div>
          </div>
          {editing ? (
            <EditRevision
              version={version}
              onDone={(id) => {
                setEditing(false);
                if (id) setSelectedId(id);
                refresh();
              }}
            />
          ) : (
            <TranscriptViewer
              version={version}
              video={v}
              jobArtifacts={job.data?.artifacts || {}}
              onSeek={seek}
              onEdit={() => setEditing(true)}
            />
          )}
        </div>
      )}
    </>
  );
}
