import { useState } from "react";
import { date, go, useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Empty, ErrorBanner, Loading } from "../../shared/components";
import type {
  Analysis,
  EvaluationReview,
  EvaluationSample,
  EvaluationStats,
  FullAnalysis,
  Video,
} from "../../shared/types";

const kindLabel = {
  hook: "开头分析",
  full: "全片分析",
  transcript: "全文转写",
} as Record<string, string>;
const verdictLabel = {
  support: "支持",
  doubt: "存疑",
  error: "错误",
} as Record<string, string>;

function SampleRow({ sample }: { sample: EvaluationSample }) {
  const { refresh } = useWorkbench();
  const video = useResource<Video>(
    `/api/videos/${encodeURIComponent(sample.videoId)}`,
  );
  const hookAnalyses = useResource<{ items: Analysis[] }>(
    sample.kind === "hook"
      ? `/api/videos/${encodeURIComponent(sample.videoId)}/analyses`
      : null,
  );
  const fullAnalyses = useResource<{ items: FullAnalysis[] }>(
    sample.kind === "full"
      ? `/api/videos/${encodeURIComponent(sample.videoId)}/full-analyses`
      : null,
  );
  const transcripts = useResource<any>(
    sample.kind === "transcript"
      ? `/api/videos/${encodeURIComponent(sample.videoId)}/transcripts`
      : null,
  );
  const reviews = useResource<{ items: EvaluationReview[] }>(
    `/api/evaluation/reviews/${encodeURIComponent(sample.id)}`,
  );
  const [verdict, setVerdict] = useState<"support" | "doubt" | "error">(
    "support",
  );
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const candidates =
    sample.kind === "hook"
      ? (hookAnalyses.data?.items || []).filter(
          (a) => (a.artifacts?.windowSeconds ?? 3) === sample.windowSeconds,
        )
      : sample.kind === "transcript"
        ? transcripts.data?.items || []
        : fullAnalyses.data?.items || [];
  const [analysisId, setAnalysisId] = useState("");
  const selectedAnalysis = analysisId || candidates[0]?.id;
  async function review() {
    setBusy(true);
    setError("");
    try {
      if (!selectedAnalysis)
        throw new Error("这个样本还没有可评测的分析结果。");
      await api("/api/evaluation/reviews", {
        method: "POST",
        body: JSON.stringify({
          sampleId: sample.id,
          analysisId: selectedAnalysis,
          verdict,
          reason: reason.trim(),
        }),
      });
      setReason("");
      refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="eval-sample">
      <div className="eval-head">
        <div>
          <h3>
            {video.data?.title || sample.videoId}
            <span className="subtle-tag">{kindLabel[sample.kind]}</span>
            {sample.windowSeconds != null && (
              <span className="subtle-tag">前{sample.windowSeconds}秒</span>
            )}
            {sample.heldOut && <span className="subtle-tag">复核集</span>}
          </h3>
          <p className="field-help">
            人工参考：{JSON.stringify(sample.reference).slice(0, 200)}
            {sample.notes && ` · 备注：${sample.notes}`}
          </p>
        </div>
        <button
          className="btn small"
          disabled={!selectedAnalysis}
          onClick={() =>
            go(
              `${sample.kind === "hook" ? "detail" : sample.kind === "transcript" ? "transcript" : "full"}/${encodeURIComponent(sample.videoId)}/${encodeURIComponent(selectedAnalysis || "")}`,
            )
          }
        >
          {sample.kind === "transcript" ? "打开文案" : "打开分析"}
        </button>
      </div>
      <div className="eval-body">
        <div className="eval-review-form">
          <select
            className="select-input"
            value={selectedAnalysis}
            onChange={(event) => setAnalysisId(event.target.value)}
          >
            {candidates.map((candidate: any) => (
              <option key={candidate.id} value={candidate.id}>
                v{candidate.version} · {candidate.model} ·{" "}
                {date(candidate.createdAt)}
              </option>
            ))}
          </select>
          <div className="verdict-buttons">
            {(["support", "doubt", "error"] as const).map((value) => (
              <button
                key={value}
                className={`btn small ${verdict === value ? "primary" : ""}`}
                onClick={() => setVerdict(value)}
              >
                {verdictLabel[value]}
              </button>
            ))}
          </div>
          <input
            className="patch-input"
            value={reason}
            maxLength={2000}
            placeholder="判断原因（对照人工参考，说明支持或存疑/错误的具体点）"
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            className="btn primary"
            disabled={busy || !selectedAnalysis || !reason.trim()}
            onClick={() => void review()}
          >
            {busy ? "提交中" : "记录判断"}
          </button>
          <ErrorBanner
            error={
              error ||
              hookAnalyses.error ||
              fullAnalyses.error ||
              transcripts.error ||
              video.error
            }
          />
        </div>
        {reviews.data?.items.length ? (
          <div className="eval-reviews">
            {reviews.data.items.map((review) => (
              <p key={review.id}>
                <span
                  className={`subtle-tag ${review.verdict === "support" ? "done" : review.verdict === "error" ? "failed" : ""}`}
                >
                  {verdictLabel[review.verdict]}
                </span>
                {review.reason}
                <small>{date(review.createdAt)}</small>
              </p>
            ))}
          </div>
        ) : (
          <p className="field-help">
            还没有人工判断记录。评测不把同一个模型的输出当作参考答案。
          </p>
        )}
      </div>
    </section>
  );
}

export function Evaluation() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{
    items: EvaluationSample[];
    stats: EvaluationStats;
  }>("/api/evaluation/samples");
  const [videoId, setVideoId] = useState("");
  const [kind, setKind] = useState<"hook" | "full" | "transcript">("hook");
  const [windowSeconds, setWindowSeconds] = useState(5);
  const [reference, setReference] = useState("");
  const [heldOut, setHeldOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const stats = data?.stats;
  async function createSample() {
    setBusy(true);
    setActionError("");
    try {
      const parsed = JSON.parse(reference || "{}");
      await api("/api/evaluation/samples", {
        method: "POST",
        body: JSON.stringify({
          videoId: videoId.trim(),
          kind,
          windowSeconds: kind === "hook" ? windowSeconds : null,
          reference: parsed,
          heldOut,
        }),
      });
      setVideoId("");
      setReference("");
      refresh();
      notify("评测样本已建立。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>评测（内部）</h1>
          <p className="page-description">
            这是内部质量复核：先填写人工参考，再对照结果标注支持、存疑或错误；下方统计是人工标记数量，不是系统准确率。
          </p>
        </div>
        {stats && (
          <div className="eval-stats">
            <span>
              样本 <strong>{stats.total}</strong>
            </span>
            <span>
              复核集 <strong>{stats.heldOut}</strong>
            </span>
            <span>
              已复核 <strong>{stats.reviewed}</strong>
            </span>
            <span>
              支持 <strong className="ok-text">{stats.verdicts.support}</strong>
            </span>
            <span>
              存疑 <strong>{stats.verdicts.doubt}</strong>
            </span>
            <span>
              错误{" "}
              <strong className="error-text">{stats.verdicts.error}</strong>
            </span>
          </div>
        )}
      </div>
      <div className="project-create settings-panel">
        <h2>建立评测样本</h2>
        <ErrorBanner error={actionError} />
        <div className="form-row">
          <label className="form-field">
            <span>视频ID（来自视频库）</span>
            <input
              value={videoId}
              placeholder="例如 7708361406186820426"
              onChange={(event) => setVideoId(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>评测类型</span>
            <select
              className="select-input"
              value={kind}
              onChange={(event) => setKind(event.target.value as any)}
            >
              <option value="hook">开头分析</option>
              <option value="full">全片分析</option>
              <option value="transcript">全文转写</option>
            </select>
          </label>
          {kind === "hook" && (
            <label className="form-field">
              <span>观察窗口（秒）</span>
              <input
                type="number"
                min={1}
                max={30}
                value={windowSeconds}
                onChange={(event) =>
                  setWindowSeconds(Number(event.target.value) || 5)
                }
              />
            </label>
          )}
        </div>
        <label className="form-field">
          <span>人工参考（JSON）</span>
          <textarea
            value={reference}
            placeholder={
              '{"人工参考台词":"...","人工参考字幕":"...","人工钩子起止":[0,3],"说明":"..."}'
            }
            onChange={(event) => setReference(event.target.value)}
          />
        </label>
        <label className="form-field check-field">
          <input
            type="checkbox"
            checked={heldOut}
            onChange={(event) => setHeldOut(event.target.checked)}
          />
          <span>留作未参与调试的复核集</span>
        </label>
        <div className="form-actions">
          <button
            className="btn primary"
            disabled={busy || !videoId.trim() || !reference.trim()}
            onClick={() => void createSample()}
          >
            建立样本
          </button>
        </div>
      </div>
      <ErrorBanner error={error} />
      {loading && !data ? (
        <Loading />
      ) : !data?.items.length ? (
        <Empty title="还没有评测样本" icon="eval">
          <p>
            建议覆盖不同长度、题材、字幕与口播差异、背景音乐、无口播和相近但不相同主题。
          </p>
        </Empty>
      ) : (
        <div className="eval-list">
          {data.items.map((sample) => (
            <SampleRow key={sample.id} sample={sample} />
          ))}
        </div>
      )}
    </>
  );
}
