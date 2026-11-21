import { useEffect, useRef, useState } from "react";
import {
  date,
  getBackLabel,
  go,
  goBack,
  modeLabel,
  stageKeysByMode,
  stageNamesByMode,
  statusClass,
  useResource,
  useWorkbench,
} from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Cover, Empty, ErrorBanner, Loading } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { AnalysisBatch, Job } from "../../shared/types";

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} 秒`;
const stateNames: Record<string, string> = {
  queued: "排队中",
  running: "处理中",
  completed: "已完成",
  failed: "失败",
};

function useNow(running: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function JobRow({
  job,
  expanded,
  onExpand,
  showItemDelete = false,
}: {
  job: Job;
  expanded: boolean;
  onExpand: () => void;
  showItemDelete?: boolean;
}) {
  const { refresh, notify } = useWorkbench();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const now = useNow(job.status === "running" || job.status === "queued");
  const mode = job.mode || "hook";
  const names = stageNamesByMode[mode] || stageNamesByMode.hook;
  const keys = stageKeysByMode[mode] || stageKeysByMode.hook;
  const stage = Math.max(0, keys.indexOf(job.stage));
  const elapsed = job.startedAt
    ? Math.max(0, (job.finishedAt || now) - job.startedAt)
    : null;
  const queueMs = Math.max(
    0,
    (job.startedAt || job.finishedAt || now) - job.createdAt,
  );
  const v = job.video;
  const artifacts = job.artifacts || {};

  async function retry() {
    setBusy(true);
    setError("");
    try {
      await api(`/api/jobs/${encodeURIComponent(job.id)}/retry`, {
        method: "POST",
        body: "{}",
      });
      refresh();
      notify("任务已重新加入队列，已完成的素材会尽量复用。");
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteJobRecord() {
    if (!window.confirm("确定删除此条任务记录吗？（不会删除视频素材）")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/jobs/${encodeURIComponent(job.id)}`, {
        method: "DELETE",
      });
      refresh();
      notify("任务记录已删除。");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const subtitle =
    mode === "hook"
      ? `前${job.windowSeconds ?? 3}秒钩子分析`
      : mode === "full"
        ? "全片结构分析"
        : "全文转写";
  const resultLink =
    mode === "hook"
      ? `detail/${encodeURIComponent(job.videoId)}/${encodeURIComponent(job.analysisId!)}`
      : mode === "full"
        ? `full/${encodeURIComponent(job.videoId)}/${encodeURIComponent(job.analysisId!)}`
        : `transcript/${encodeURIComponent(job.videoId)}`;
  const resultLabel = mode === "transcript" ? "查看文案" : "查看结果";

  return (
    <>
      <div className="task-row">
        <Cover
          className="task-thumb"
          url={v?.coverUrl}
          alt={v?.title || "视频封面"}
        />
        <div>
          <p className="task-title">{v?.title || job.videoId}</p>
          <p className="task-author">
            {v?.authorName || "本地视频"} · {subtitle}
            <span className="mode-tag">{modeLabel(mode)}</span>
          </p>
        </div>
        <span
          className={`task-state ${statusClass(job.status)} ${job.status === "running" ? "spinning" : ""}`}
        >
          <Icon
            name={
              job.status === "completed"
                ? "check"
                : job.status === "failed"
                  ? "error"
                  : job.status === "running"
                    ? "refresh"
                    : "clock"
            }
          />
          {job.status === "running" ? names[stage] : stateNames[job.status]}
        </span>
        <span className="task-time">
          {elapsed == null ? "等待处理" : seconds(elapsed)}
        </span>
        <div className="task-actions">
          {job.status === "completed" ? (
            <button onClick={() => go(resultLink)}>{resultLabel}</button>
          ) : job.status === "failed" ? (
            <button disabled={busy} onClick={() => void retry()}>
              {busy ? "提交中" : "重试"}
            </button>
          ) : null}
          <button
            aria-label={`${expanded ? "收起" : "展开"}${v?.title || job.videoId}处理过程`}
            aria-expanded={expanded}
            onClick={onExpand}
          >
            <Icon name={expanded ? "down" : "chevron"} />
          </button>
        </div>
      </div>
      {expanded && (
        <div className="task-expand">
          <div className="stage-list">
            {names.map((name, index) => (
              <div
                key={`${mode}-${index}`}
                className={`stage ${job.status === "completed" || index < stage ? "complete" : job.status === "running" && index === stage ? "current" : ""}`}
              >
                {name}
                {artifacts.stageTimings?.[keys[index]] != null && (
                  <small>{seconds(artifacts.stageTimings[keys[index]])}</small>
                )}
              </div>
            ))}
          </div>
          <div className="task-timings">
            <span>
              排队 <strong>{seconds(queueMs)}</strong>
            </span>
            <span>
              实际处理{" "}
              <strong>{elapsed == null ? "尚未开始" : seconds(elapsed)}</strong>
            </span>
            {artifacts.stageTimings?.acquiring != null && (
              <span>
                下载／获取{" "}
                <strong>{seconds(artifacts.stageTimings.acquiring)}</strong>
              </span>
            )}
          </div>
          <ErrorBanner error={error || job.error} />
          {job.status === "queued" && (
            <p className="artifact-caption">
              任务已保存在本机，等待执行。关闭网页后，本机服务会继续处理。
            </p>
          )}
          {mode === "transcript" &&
            artifacts.transcriptVersion !== undefined && (
              <p className="artifact-caption">
                已保存文案版本 {String(artifacts.transcriptVersion)}（
                {String(artifacts.timingSource ?? "")}），共{" "}
                {String(artifacts.segmentCount ?? "")} 段、
                {String(artifacts.textLength ?? "")} 字。
              </p>
            )}
          {typeof artifacts.asrWarning === "string" && artifacts.asrWarning && (
            <p className="warning-note">{artifacts.asrWarning}</p>
          )}
          {job.status === "running" && (
            <p className="running-note">
              进度 {Math.round(Math.max(0, Math.min(job.progress || 0, 100)))}
              %，当前为实际处理状态。
            </p>
          )}
          {job.attempt > 1 && (
            <p className="running-note">第 {job.attempt} 次执行</p>
          )}
        </div>
      )}
    </>
  );
}

export function Tasks({ focusBatch }: { focusBatch?: string }) {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{ items: AnalysisBatch[] }>(
    "/api/batches",
  );
  const [expanded, setExpanded] = useState<string>();
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [batchDeleteConfirmOpen, setBatchDeleteConfirmOpen] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [batchActionError, setBatchActionError] = useState("");
  const initializedFocus = useRef<string | undefined>(undefined);
  const batches = data?.items || [];

  // 哪些批次可以安全删除（无 running/queued 任务）
  const deletableBatches = batches.filter(
    (b) => !b.jobs.some((job) => ["queued", "running"].includes(job.status)),
  );
  const isAllDeletableSelected =
    deletableBatches.length > 0 &&
    deletableBatches.every((b) => selectedBatchIds.includes(b.id));

  function toggleSelectAll() {
    if (isAllDeletableSelected) {
      setSelectedBatchIds([]);
    } else {
      setSelectedBatchIds(deletableBatches.map((b) => b.id));
    }
  }

  function toggleBatch(id: string) {
    setSelectedBatchIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleBatchDeleteMultiple() {
    if (!selectedBatchIds.length) return;
    setDeletingBatch(true);
    setBatchActionError("");
    try {
      await Promise.all(
        selectedBatchIds.map((id) =>
          api(`/api/batches/${encodeURIComponent(id)}`, { method: "DELETE" }),
        ),
      );
      setSelectedBatchIds([]);
      setBatchDeleteConfirmOpen(false);
      refresh();
      notify("已批量删除选中的分析批次记录。");
    } catch (err) {
      setBatchActionError(errorText(err));
    } finally {
      setDeletingBatch(false);
    }
  }

  useEffect(() => {
    if (
      focusBatch &&
      batches.length &&
      initializedFocus.current !== focusBatch
    ) {
      const batch = batches.find((item) => item.id === focusBatch);
      if (batch?.jobs[0]) {
        setExpanded(batch.jobs[0].id);
        initializedFocus.current = focusBatch;
      }
    }
  }, [focusBatch, batches]);

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>分析任务</h1>
          <p className="page-description">
            查看实际处理阶段、已产出素材和失败原因，支持多选批量管理清理。
          </p>
        </div>
        <div className="page-actions-group">
          {deletableBatches.length > 0 && (
            <label className="batch-select-all-label" title="全选所有可删除的批次记录">
              <input
                type="checkbox"
                checked={isAllDeletableSelected}
                onChange={toggleSelectAll}
              />
              <span>全选可清理</span>
            </label>
          )}
          <button className="btn" onClick={() => go("library")}>
            <Icon name="library" />
            选择视频
          </button>
        </div>
      </div>

      <ErrorBanner error={error} />
      {loading && !data ? (
        <Loading />
      ) : !batches.length ? (
        <Empty title="还没有分析任务" icon="tasks">
          <p>在视频库中勾选素材，即可批量分析所选开头范围。</p>
          <button className="btn primary" onClick={() => go("library")}>
            去选择视频
          </button>
        </Empty>
      ) : (
        batches.map((batch) => {
          const progress = batch.total
            ? batch.jobs.reduce(
                (value, job) =>
                  value +
                  (["completed", "failed"].includes(job.status)
                    ? 100
                    : Math.max(0, Math.min(job.progress || 0, 100))),
                0,
              ) / batch.total
            : 0;
          const isRunning = batch.jobs.some((job) =>
            ["queued", "running"].includes(job.status),
          );
          const isSelected = selectedBatchIds.includes(batch.id);

          return (
            <section
              className={`task-batch ${focusBatch === batch.id ? "focused-batch" : ""} ${isSelected ? "selected-batch" : ""}`}
              key={batch.id}
            >
              <div className="batch-heading">
                <div className="batch-heading-main">
                  <label
                    className={`batch-check-box ${isRunning ? "disabled" : ""}`}
                    title={isRunning ? "批次内有运行中的任务，不可删除" : "勾选以批量删除"}
                  >
                    <input
                      type="checkbox"
                      disabled={isRunning}
                      checked={isSelected}
                      onChange={() => toggleBatch(batch.id)}
                    />
                  </label>
                  <div>
                    <h2>{batch.name}</h2>
                    <p className="batch-subtitle">
                      {date(batch.createdAt)} · {batch.total} 条视频
                      {batch.failed ? ` · ${batch.failed} 条失败` : ""}
                    </p>
                  </div>
                </div>

                <div className="batch-summary">
                  <div
                    className="batch-progress"
                    aria-label={`批次已处理 ${Math.round(progress)}%`}
                  >
                    <span style={{ width: `${progress}%` }} />
                  </div>
                  <span className="batch-progress-label">
                    {batch.completed}/{batch.total} 完成
                  </span>
                  {batch.completed > 0 ? (
                    batch.total > 1 ? (
                      <button
                        className="btn small quiet"
                        onClick={() =>
                          go(`results/${encodeURIComponent(batch.id)}`)
                        }
                        title="查看全部视频的批次汇总表格"
                      >
                        批次汇总
                      </button>
                    ) : null
                  ) : (
                    <span className="subtle-tag">
                      {stateNames[batch.status] || "处理中"}
                    </span>
                  )}
                </div>
              </div>

              {batch.jobs.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  expanded={expanded === job.id}
                  onExpand={() =>
                    setExpanded((previous) =>
                      previous === job.id ? undefined : job.id,
                    )
                  }
                />
              ))}
            </section>
          );
        })
      )}

      {/* 批量删除多批次确认弹窗 */}
      {batchDeleteConfirmOpen && (
        <dialog
          className="confirm-dialog"
          open
          onCancel={() => setBatchDeleteConfirmOpen(false)}
        >
          <div className="dialog-head">
            <h2>批量删除分析批次</h2>
            <button
              className="icon-button"
              onClick={() => setBatchDeleteConfirmOpen(false)}
              aria-label="关闭"
            >
              <Icon name="close" />
            </button>
          </div>
          {batchActionError && <ErrorBanner error={batchActionError} />}
          <p className="dialog-body-text">
            确定要批量删除选中的 <strong>{selectedBatchIds.length}</strong> 个分析批次及其所有任务记录吗？
          </p>
          <p className="field-help">
            此操作仅物理清理已选任务的历史进度记录，不会删除视频库中的视频素材。
          </p>
          <div className="dialog-actions">
            <button
              className="btn"
              disabled={deletingBatch}
              onClick={() => setBatchDeleteConfirmOpen(false)}
            >
              取消
            </button>
            <button
              className="btn danger"
              disabled={deletingBatch}
              onClick={() => void handleBatchDeleteMultiple()}
            >
              {deletingBatch ? "正在批量删除..." : `批量删除 (${selectedBatchIds.length})`}
            </button>
          </div>
        </dialog>
      )}

      {/* 底部悬浮批量操作栏 */}
      {selectedBatchIds.length > 0 && (
        <aside className="selection-bar" aria-label="批次批量操作">
          <div className="selection-summary">
            <span className="selection-count">
              已选中 <strong>{selectedBatchIds.length}</strong> 个分析批次
            </span>
          </div>
          <div className="selection-actions">
            <button
              type="button"
              className="btn quiet"
              onClick={() => setSelectedBatchIds([])}
            >
              取消选择
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => setBatchDeleteConfirmOpen(true)}
            >
              <Icon name="trash" />
              <span>批量删除 ({selectedBatchIds.length})</span>
            </button>
          </div>
        </aside>
      )}

      <p className="field-help">
        下载、语音识别和模型调用分别执行。网页重连会重新读取持久化任务；电脑休眠或关闭服务期间不会继续处理。
      </p>
    </>
  );
}

function ResultRow({ job }: { job: Job }) {
  const mode = job.mode || "hook";
  const route =
    mode === "transcript"
      ? `/api/transcripts/${job.artifacts.transcriptVersionId}`
      : mode === "full"
        ? `/api/full-analyses/${job.analysisId}`
        : `/api/analyses/${job.analysisId}`;
  const { data, error, loading } = useResource<any>(route);
  return (
    <tr>
      <td>
        <div className="table-video">
          <Cover
            url={job.video?.coverUrl}
            alt={job.video?.title || job.videoId}
          />
          <p>{job.video?.title || job.videoId}</p>
        </div>
      </td>
      <td>
        {data?.report?.hookTypes?.length ? (
          data.report.hookTypes.map((type: string) => (
            <span key={type} className="table-hook">
              {type}
            </span>
          ))
        ) : (
          <span className="field-help">
            {loading ? "正在读取" : "没有明显钩子"}
          </span>
        )}
      </td>
      <td className="result-summary">
        {error ||
          data?.report?.headline ||
          data?.report?.overview?.topic ||
          data?.text?.slice(0, 120) ||
          data?.report?.summary ||
          "—"}
      </td>
      <td>
        <button
          className="card-action"
          onClick={() =>
            go(
              `${mode === "transcript" ? "transcript" : mode === "full" ? "full" : "detail"}/${encodeURIComponent(job.videoId)}${mode === "transcript" ? "" : "/" + encodeURIComponent(job.analysisId!)}`,
            )
          }
        >
          查看依据
          <Icon name="chevron" />
        </button>
      </td>
    </tr>
  );
}

export function Results({ batchId }: { batchId: string }) {
  const { data, error, loading } = useResource<AnalysisBatch>(
    `/api/batches/${encodeURIComponent(batchId)}`,
  );
  const done = data?.jobs.filter((job) => job.status === "completed") || [];
  return (
    <>
      <button className="back-button" onClick={() => goBack("tasks")}>
        <Icon name="back" />
        {getBackLabel("tasks")}
      </button>
      <div className="page-heading">
        <div>
          <h1>{data?.name || "批次结果"}</h1>
          <p className="page-description">
            {done.length} 条已完成结果；其余任务完成后会自动更新。
          </p>
        </div>
      </div>
      <ErrorBanner error={error} />
      {loading && !data ? (
        <Loading />
      ) : !done.length ? (
        <Empty title="这个批次还没有完成的结果" icon="tasks">
          <p>可以返回任务页查看处理进度或失败原因。</p>
          <button
            className="btn"
            onClick={() => go(`tasks/${encodeURIComponent(batchId)}`)}
          >
            查看任务
          </button>
        </Empty>
      ) : (
        <div className="task-batch table-scroll">
          <table className="result-table">
            <thead>
              <tr>
                <th>视频</th>
                <th>钩子类型</th>
                <th>核心结论</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {done.map((job) => (
                <ResultRow key={job.id} job={job} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
