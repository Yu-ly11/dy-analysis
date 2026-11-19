import { useEffect, useState } from "react";
import {
  date,
  duration,
  go,
  quantity,
  statusClass,
  statusLabel,
  useResource,
  useWorkbench,
} from "../../app/state";
import { api, errorText } from "../../shared/api";
import {
  Cover,
  Empty,
  ErrorBanner,
  ImportActions,
  Loading,
  Preview,
} from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { Page, Video } from "../../shared/types";
import { WindowPicker } from "../analysis/window";

export function Library() {
  const { dashboard, refresh, notify } = useWorkbench();
  const [windowSeconds, setWindowSeconds] = useState(5);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [batch, setBatch] = useState("all");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<Video>();
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");
  const params = new URLSearchParams({
    search: query,
    status,
    batchId: batch,
    sort,
    page: String(page),
    limit: "20",
  });
  const { data, error, loading } = useResource<Page<Video>>(
    `/api/videos?${params}`,
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(timer);
  }, [search]);
  const items = data?.items || [];
  const eligible = items.filter(
    (video) => !video.isImage && !["running", "queued"].includes(video.status),
  );
  const allChecked =
    eligible.length > 0 && eligible.every((video) => selected.has(video.id));
  const collectionBatches = dashboard?.collectionBatches || [];
  const counts = dashboard?.counts;
  const filters: { value: string; label: string; count?: number }[] = [
    { value: "all", label: "全部视频", count: dashboard?.videoCount },
    { value: "unanalysed", label: "未分析", count: counts?.unanalysed },
    { value: "completed", label: "已分析", count: counts?.completed },
    { value: "running", label: "分析中", count: counts?.running },
    { value: "queued", label: "排队中", count: counts?.queued },
    { value: "failed", label: "失败", count: counts?.failed },
    { value: "hidden", label: "已移除" },
  ];
  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  async function analyze(ids: string[]) {
    if (status === "hidden") {
      setActionError("请先恢复素材，再开始分析。");
      return;
    }
    if (!ids.length || submitting) return;
    setSubmitting(true);
    setActionError("");
    try {
      const result = await api<{ batchId: string; jobIds: string[] }>(
        "/api/analysis",
        {
          method: "POST",
          body: JSON.stringify({ videoIds: ids, windowSeconds }),
        },
      );
      setSelected(new Set());
      refresh();
      notify(`已创建 ${result.jobIds.length} 条开头分析任务。`);
      go(`tasks/${encodeURIComponent(result.batchId)}`);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  }
  async function analyzeFull(ids: string[]) {
    if (!ids.length || submitting) return;
    setSubmitting(true);
    setActionError("");
    try {
      const result = await api<{ batchId: string; jobIds: string[] }>(
        "/api/analysis",
        {
          method: "POST",
          body: JSON.stringify({ videoIds: ids, mode: "full" }),
        },
      );
      setSelected(new Set());
      refresh();
      notify(`已创建 ${result.jobIds.length} 条全片分析任务。`);
      go(`tasks/${encodeURIComponent(result.batchId)}`);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  }
  async function extractTranscripts(ids: string[]) {
    if (!ids.length || submitting) return;
    setSubmitting(true);
    setActionError("");
    try {
      const result = await api<{ batchId: string; jobIds: string[] }>(
        "/api/transcriptions",
        { method: "POST", body: JSON.stringify({ videoIds: ids }) },
      );
      setSelected(new Set());
      refresh();
      notify(`已创建 ${result.jobIds.length} 条全文转写任务。`);
      go(`tasks/${encodeURIComponent(result.batchId)}`);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  }
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [projectsError, setProjectsError] = useState("");
  const projects = useResource<{ items: { id: string; title: string }[] }>(
    "/api/projects",
  );
  async function addToProject() {
    if (!projectId) return;
    setSubmitting(true);
    setProjectsError("");
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/materials`, {
        method: "POST",
        body: JSON.stringify({ videoIds: [...selected] }),
      });
      setSelected(new Set());
      setAddProjectOpen(false);
      refresh();
      notify("已加入研究项目。");
      go(`project/${encodeURIComponent(projectId)}`);
    } catch (error) {
      setProjectsError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  }
  async function hideOrRestore(restore: boolean) {
    setSubmitting(true);
    setActionError("");
    try {
      await api(`/api/videos/${restore ? "restore" : "hide"}`, {
        method: "POST",
        body: JSON.stringify({ videoIds: [...selected] }),
      });
      setSelected(new Set());
      refresh();
      notify(
        restore
          ? "素材已恢复到视频库。"
          : "已从视频库移除，可在已移除列表恢复；分析历史和插件数据仍保留。",
      );
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  }
  async function permanentlyDelete() {
    if (!selected.size) return;
    const confirmed = window.confirm(
      `确定要彻底删除已选中的 ${selected.size} 条视频吗？\n\n注意：这将永久删除对应的所有分析报告、转写文案以及本地下载的视频与图片文件，彻底释放磁盘空间，且无法恢复！`,
    );
    if (!confirmed) return;
    setSubmitting(true);
    setActionError("");
    try {
      await api("/api/videos/delete", {
        method: "POST",
        body: JSON.stringify({ videoIds: [...selected] }),
      });
      setSelected(new Set());
      refresh();
      notify("已彻底删除视频并清理本地媒体文件。");
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  }
  const sources = dashboard?.connection?.sources || [];
  const lastSync = Math.max(
    0,
    ...sources.map(
      (source) =>
        source.lastSyncAt || source.lastSeenAt || source.lastSeen || 0,
    ),
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>视频库</h1>
          <p className="page-description">选择采集素材，研究开头的表达。</p>
        </div>
        <div className="heading-actions">
          <span className={`sync-status ${lastSync ? "" : "muted"}`}>
            <Icon name={lastSync ? "check" : "plug"} />
            {lastSync ? `最近同步 ${date(lastSync)}` : "尚未连接采集插件"}
          </span>
          <button className="btn" onClick={() => go("settings/connection")}>
            <Icon name="plug" />
            插件连接
          </button>
        </div>
      </div>
      <div className="toolbar">
        <div className="status-tabs" aria-label="按分析状态筛选">
          {filters.map((filter) => (
            <button
              key={filter.value}
              className={`status-tab ${status === filter.value ? "active" : ""}`}
              aria-pressed={status === filter.value}
              onClick={() => {
                setStatus(filter.value);
                setPage(1);
                setSelected(new Set());
              }}
            >
              {filter.label}
              {filter.count !== undefined && (
                <span className="tab-number">{filter.count}</span>
              )}
            </button>
          ))}
        </div>
      </div>
      <WindowPicker value={windowSeconds} onChange={setWindowSeconds} />
      <div className="filters">
        <label className="search-box">
          <Icon name="search" />
          <input
            type="search"
            placeholder="搜索视频标题或作者"
            aria-label="搜索视频标题或作者"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <select
          className="select-input"
          aria-label="采集批次"
          value={batch}
          onChange={(event) => {
            setBatch(event.target.value);
            setPage(1);
          }}
        >
          <option value="all">全部采集批次</option>
          {collectionBatches.map((item) => (
            <option value={item.id} key={item.id}>
              {item.label || item.name || item.keyword || item.id}
            </option>
          ))}
        </select>
        <select
          className="select-input"
          aria-label="排序方式"
          value={sort}
          onChange={(event) => {
            setSort(event.target.value);
            setPage(1);
          }}
        >
          <option value="newest">最近采集</option>
          <option value="likes">点赞最多</option>
          <option value="oldest">最早采集</option>
        </select>
        <span className="filter-spacer" />
        <label className="select-all">
          <input
            type="checkbox"
            checked={allChecked}
            disabled={!eligible.length}
            aria-label="选择当前页可分析的视频"
            onChange={(event) =>
              setSelected((previous) => {
                const next = new Set(previous);
                eligible.forEach((video) =>
                  event.target.checked
                    ? next.add(video.id)
                    : next.delete(video.id),
                );
                return next;
              })
            }
          />
          全选本页
        </label>
      </div>
      <ErrorBanner error={error || actionError}>
        <button className="text-button" onClick={() => go("settings/model")}>
          检查模型设置
        </button>
        <button className="text-button" onClick={refresh}>
          重新读取
        </button>
      </ErrorBanner>
      {loading && !data ? (
        <Loading />
      ) : !items.length ? (
        <Empty
          title={
            dashboard?.videoCount
              ? "没有符合条件的视频"
              : "先把第一条素材带进来"
          }
          icon={dashboard?.videoCount ? "search" : "library"}
        >
          {dashboard?.videoCount ? (
            <>
              <p>试试其他标题、作者或采集批次。</p>
              <button
                className="btn"
                onClick={() => {
                  setSearch("");
                  setQuery("");
                  setStatus("all");
                  setBatch("all");
                  setPage(1);
                }}
              >
                清除筛选
              </button>
            </>
          ) : (
            <>
              <p>
                连接原来的采集插件，历史和新增素材会自动同步。
                <br />
                也可以导入插件导出的 JSON，或上传本地视频。
              </p>
              <button
                className="btn primary"
                onClick={() => go("settings/connection")}
              >
                <Icon name="plug" />
                连接采集插件
              </button>
              <ImportActions onDone={() => refresh()} />
            </>
          )}
        </Empty>
      ) : (
        <div className="video-grid">
          {items.map((video) => (
            <article
              key={video.id}
              className={`video-card ${selected.has(video.id) ? "selected" : ""}`}
            >
              <div className="cover-wrap">
                <label className="cover-check">
                  <input
                    type="checkbox"
                    checked={selected.has(video.id)}
                    aria-label={`选择视频：${video.title}`}
                    disabled={
                      video.isImage ||
                      ["queued", "running"].includes(video.status)
                    }
                    onChange={() => toggle(video.id)}
                  />
                </label>
                <button
                  className="cover-open"
                  onClick={() => setPreview(video)}
                  aria-label={`预览：${video.title}`}
                >
                  <Cover url={video.coverUrl} alt={video.title} />
                  <span className="cover-play">
                    <Icon name="play" />
                  </span>
                </button>
                <span className={`card-state ${statusClass(video.status)}`}>
                  <Icon
                    name={
                      video.status === "completed"
                        ? "check"
                        : video.status === "failed"
                          ? "error"
                          : "clock"
                    }
                  />
                  {video.isImage ? "图集" : statusLabel(video.status)}
                </span>
                <span className="duration">{duration(video.durationMs)}</span>
              </div>
              <div className="card-body">
                <button
                  className="card-title"
                  onClick={() => setPreview(video)}
                  title={video.title}
                >
                  {video.title || "未命名视频"}
                </button>
                <div className="author-line">
                  <span className="author-avatar">
                    {video.authorName?.[0] || "影"}
                  </span>
                  <span>{video.authorName || "本地视频"}</span>
                  <span className="author-date">
                    {date(video.collectedAt).split(" ")[0]}
                  </span>
                </div>
                <div className="metrics">
                  <span
                    className="metric"
                    title={`点赞：${video.likes ?? "未提供"}`}
                  >
                    <Icon name="heart" />
                    {quantity(video.likes)}
                  </span>
                  <span
                    className="metric"
                    title={`评论：${video.comments ?? "未提供"}`}
                  >
                    <Icon name="comment" />
                    {quantity(video.comments)}
                  </span>
                  <span
                    className="metric"
                    title={`收藏：${video.saves ?? "未提供"}`}
                  >
                    <Icon name="bookmark" />
                    {quantity(video.saves)}
                  </span>
                </div>
                <div className="card-footer">
                  <span className="batch-label">
                    {video.keyword ||
                      collectionBatches.find(
                        (batch) => batch.id === video.batchId,
                      )?.label ||
                      collectionBatches.find(
                        (batch) => batch.id === video.batchId,
                      )?.name ||
                      (video.localMediaPath ? "本地上传" : "采集素材")}
                  </span>
                  {video.latestAnalysisId ? (
                    <button
                      className="card-action"
                      onClick={() =>
                        go(`detail/${encodeURIComponent(video.id)}`)
                      }
                    >
                      查看分析
                      <Icon name="chevron" />
                    </button>
                  ) : ["queued", "running"].includes(video.status) ? (
                    <button className="card-action" onClick={() => go("tasks")}>
                      查看进度
                      <Icon name="chevron" />
                    </button>
                  ) : !video.isImage ? (
                    <button
                      className="card-action"
                      disabled={submitting}
                      onClick={() => void analyze([video.id])}
                    >
                      {video.status === "failed" ? "重新分析" : "分析开头"}
                      <Icon name="spark" />
                    </button>
                  ) : (
                    <span className="field-help">暂不分析图集</span>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      <div className="gallery-footer">
        <span>
          {data
            ? `共 ${data.total} 条，当前第 ${data.page} 页`
            : "数据保存在本机工作台"}
        </span>
        {data && data.total > data.limit && (
          <div className="pagination">
            <button
              className="btn small"
              disabled={page <= 1}
              onClick={() => setPage((value) => value - 1)}
            >
              上一页
            </button>
            <span>
              {page} / {Math.ceil(data.total / data.limit)}
            </span>
            <button
              className="btn small"
              disabled={page * data.limit >= data.total}
              onClick={() => setPage((value) => value + 1)}
            >
              下一页
            </button>
          </div>
        )}
      </div>
      {!!items.length && (
        <div className="library-import">
          <ImportActions
            onDone={() => {
              setPage(1);
              refresh();
            }}
          />
          <p className="field-help">
            只保存采集记录；发起分析时才获取对应视频。
          </p>
        </div>
      )}
      {selected.size > 0 && (
        <div className="selection-bar">
          <strong>已选 {selected.size} 条视频</strong>
          <button
            className="text-button"
            onClick={() => setSelected(new Set())}
          >
            取消选择
          </button>
          <p>
            {status === "hidden"
              ? "资料与历史仍保留在本机"
              : "已有分析的视频会创建新版本"}
          </p>
          <button
            className="btn"
            disabled={submitting}
            onClick={() => void hideOrRestore(status === "hidden")}
          >
            {status === "hidden" ? "恢复到视频库" : "从视频库移除"}
          </button>
          <button
            className="btn danger"
            disabled={submitting}
            onClick={() => void permanentlyDelete()}
            title="彻底删除并清理磁盘文件"
          >
            彻底删除
          </button>
          {status !== "hidden" && (
            <>
              <button
                className="btn"
                disabled={submitting}
                onClick={() => void extractTranscripts([...selected])}
              >
                <Icon name="quote" />
                提取文案
              </button>
              <button
                className="btn"
                disabled={submitting}
                onClick={() => void analyzeFull([...selected])}
              >
                <Icon name="film" />
                全片分析
              </button>
              <button
                className="btn"
                disabled={submitting}
                onClick={() => setAddProjectOpen(true)}
              >
                <Icon name="agent" />
                加入项目
              </button>
              <button
                className="btn primary"
                disabled={submitting}
                onClick={() => void analyze([...selected])}
              >
                <Icon name="spark" />
                {submitting ? "正在创建任务……" : "分析开头"}
              </button>
            </>
          )}
        </div>
      )}
      {addProjectOpen && (
        <dialog
          open
          className="dialog"
          onCancel={() => setAddProjectOpen(false)}
        >
          <div className="dialog-head">
            <h2>加入研究项目</h2>
            <button
              className="icon-button"
              onClick={() => setAddProjectOpen(false)}
              aria-label="关闭"
            >
              <Icon name="close" />
            </button>
          </div>
          <p className="field-help">
            同一视频可以属于多个项目，项目各自保存目标、对话与创作成果。
          </p>
          <ErrorBanner error={projectsError} />
          <select
            className="select-input"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">选择项目</option>
            {projects.data?.items.map((project) => (
              <option key={project.id} value={project.id}>
                {project.title}
              </option>
            ))}
          </select>
          <div className="dialog-actions">
            <button className="btn" onClick={() => setAddProjectOpen(false)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={submitting || !projectId}
              onClick={() => void addToProject()}
            >
              加入 {selected.size} 条素材
            </button>
          </div>
        </dialog>
      )}
      {preview && (
        <Preview
          video={preview}
          onClose={() => setPreview(undefined)}
          onAnalyze={(video) => void analyze([video.id])}
        />
      )}
    </>
  );
}
