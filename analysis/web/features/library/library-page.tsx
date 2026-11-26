import { useEffect, useState } from "react";
import { go, useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Preview } from "../../shared/components";
import type { Page, ResearchProject, Video } from "../../shared/types";
import {
  AddProjectDialog,
  type AddProjectMode,
} from "./components/add-project-dialog";
import { LibraryFooter } from "./components/library-footer";
import { LibraryHeader } from "./components/library-header";
import { LibraryHero, type StatusFilterItem } from "./components/library-hero";
import { SelectionBar } from "./components/selection-bar";
import { VideoGrid } from "./components/video-grid";
import { RemixScriptModal } from "../scripts/remix-modal";

/**
 * 视频库主页面组件 (Library)
 * 职责：调度视频素材列表数据、多维筛选条件、批量操作任务以及预览与归档对话框
 */
export function Library() {
  const { dashboard, refresh, notify } = useWorkbench();

  // 筛选与控制状态
  const [windowSeconds, setWindowSeconds] = useState(5);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [batch, setBatch] = useState("all");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);

  // 批量选择与交互状态
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<Video>();
  const [remixVideo, setRemixVideo] = useState<Video>();
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");

  // 加入项目弹窗状态
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [addProjectMode, setAddProjectMode] =
    useState<AddProjectMode>("existing");
  const [projectId, setProjectId] = useState("");
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newProjectGoal, setNewProjectGoal] = useState("");
  const [projectsError, setProjectsError] = useState("");

  // 防抖处理搜索关键字（220ms 缓冲，避免频繁请求）
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(timer);
  }, [search]);

  // 构建列表请求参数并加载分页数据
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

  // 获取所有研究项目供归档选择
  const projects = useResource<{ items: { id: string; title: string }[] }>(
    "/api/projects",
  );

  // 计算当前页可勾选的有效视频项（排除图集与处理中的视频）
  const items = data?.items || [];
  const eligible = items.filter(
    (video) => !video.isImage && !["running", "queued"].includes(video.status),
  );
  const allChecked =
    eligible.length > 0 && eligible.every((video) => selected.has(video.id));

  // 状态筛选 Tab 列表与数量聚合
  const collectionBatches = dashboard?.collectionBatches || [];
  const counts = dashboard?.counts;
  const filters: StatusFilterItem[] = [
    { value: "all", label: "全部视频", count: dashboard?.videoCount },
    { value: "unanalysed", label: "未分析", count: counts?.unanalysed },
    { value: "completed", label: "已分析", count: counts?.completed },
    { value: "running", label: "分析中", count: counts?.running },
    { value: "queued", label: "排队中", count: counts?.queued },
    { value: "failed", label: "失败", count: counts?.failed },
    { value: "hidden", label: "已移除" },
  ];

  // 计算最近一次同步时间
  const sources = dashboard?.connection?.sources || [];
  const lastSync = Math.max(
    0,
    ...sources.map(
      (source) =>
        source.lastSyncAt || source.lastSeenAt || source.lastSeen || 0,
    ),
  );

  // 单条勾选/取消勾选切换
  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // 全选/取消全选本页所有可分析视频
  function handleToggleSelectAll(checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      eligible.forEach((video) =>
        checked ? next.add(video.id) : next.delete(video.id),
      );
      return next;
    });
  }

  // 切换状态 Tab
  function handleStatusChange(newStatus: string) {
    setStatus(newStatus);
    setPage(1);
    setSelected(new Set());
  }

  // 清除全部筛选重置回初始视图
  function handleClearFilters() {
    setSearch("");
    setQuery("");
    setStatus("all");
    setBatch("all");
    setPage(1);
  }

  // 业务动作：批量或单个发起【开头分析】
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
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  // 业务动作：批量发起【全片分析】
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
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  // 业务动作：批量发起【提取完整文案】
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
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  // 打开加入研究项目弹窗：若暂无研究项目则自动默认进入新建项目模式
  function openAddProjectDialog() {
    const projectList = projects.data?.items || [];
    setProjectsError("");
    setAddProjectMode(projectList.length > 0 ? "existing" : "create");
    setAddProjectOpen(true);
  }

  function closeAddProjectDialog() {
    if (submitting) return;
    setAddProjectOpen(false);
    setProjectsError("");
  }

  // 业务动作：批量加入到已有研究项目，或新建研究项目并一步加入
  async function addToProject() {
    if (submitting || !selected.size) return;
    const projectList = projects.data?.items || [];
    const effectiveMode: AddProjectMode =
      projectList.length > 0 ? addProjectMode : "create";
    const videoIds = [...selected];

    setSubmitting(true);
    setProjectsError("");
    try {
      let targetProjectId = projectId;
      let createdProject: ResearchProject | undefined;

      if (effectiveMode === "create") {
        const title = newProjectTitle.trim();
        if (!title) return;
        createdProject = await api<ResearchProject>("/api/projects", {
          method: "POST",
          body: JSON.stringify({ title, goal: newProjectGoal.trim() }),
        });
        targetProjectId = createdProject.id;
      }

      if (!targetProjectId) return;

      try {
        await api(
          `/api/projects/${encodeURIComponent(targetProjectId)}/materials`,
          {
            method: "POST",
            body: JSON.stringify({ videoIds }),
          },
        );
      } catch (err) {
        // 若新建项目已成功但加入素材失败，切换到刚创建的项目以便重试，避免重复创建
        if (createdProject) {
          refresh();
          setProjectId(createdProject.id);
          setAddProjectMode("existing");
          setNewProjectTitle("");
          setNewProjectGoal("");
          setProjectsError(
            `项目“${createdProject.title}”已创建，但加入素材失败：${errorText(err)}`,
          );
          return;
        }
        throw err;
      }

      setSelected(new Set());
      setNewProjectTitle("");
      setNewProjectGoal("");
      setProjectId("");
      setAddProjectOpen(false);
      refresh();
      notify(
        createdProject
          ? `已创建研究项目“${createdProject.title}”并加入 ${videoIds.length} 条素材。`
          : "已成功加入研究项目。",
      );
      go(`project/${encodeURIComponent(targetProjectId)}`);
    } catch (err) {
      setProjectsError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  // 业务动作：隐藏到已移除列表或从已移除恢复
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
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  // 业务动作：彻底删除素材及磁盘文件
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
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="library-page-container">
      {/* 1. 页面头部组件 */}
      <LibraryHeader
        lastSync={lastSync}
        onConnect={() => go("settings/connection")}
      />

      {/* 2. 核心控制与筛选区组件 */}
      <LibraryHero
        status={status}
        filters={filters}
        onStatusChange={handleStatusChange}
        windowSeconds={windowSeconds}
        onWindowSecondsChange={setWindowSeconds}
        searchValue={search}
        onSearchChange={setSearch}
        batch={batch}
        collectionBatches={collectionBatches}
        onBatchChange={(newBatch) => {
          setBatch(newBatch);
          setPage(1);
        }}
        sort={sort}
        onSortChange={(newSort) => {
          setSort(newSort);
          setPage(1);
        }}
        allChecked={allChecked}
        hasEligibleVideos={eligible.length > 0}
        onToggleSelectAll={handleToggleSelectAll}
      />

      {/* 错误提示横幅 */}
      {(error || actionError) && (
        <ErrorBanner error={error || actionError}>
          <button
            type="button"
            className="text-button"
            onClick={() => go("settings/model")}
          >
            检查模型设置
          </button>
          <button
            type="button"
            className="text-button"
            onClick={refresh}
          >
            重新读取
          </button>
        </ErrorBanner>
      )}

      {/* 3. 视频卡片网格与状态区 */}
      <VideoGrid
        loading={loading}
        hasData={Boolean(data)}
        items={items}
        videoCount={dashboard?.videoCount}
        selected={selected}
        collectionBatches={collectionBatches}
        submitting={submitting}
        onToggle={toggle}
        onPreview={setPreview}
        onAnalyze={(id) => void analyze([id])}
        onRemix={setRemixVideo}
        onClearFilters={handleClearFilters}
        onRefresh={() => refresh()}
      />

      {/* 4. 底栏与分页器 */}
      <LibraryFooter
        data={data}
        page={page}
        onPageChange={setPage}
        hasItems={items.length > 0}
        onImportDone={() => {
          setPage(1);
          refresh();
        }}
      />

      {/* 5. 批量勾选操作悬浮栏 */}
      <SelectionBar
        selectedCount={selected.size}
        status={status}
        submitting={submitting}
        onClear={() => setSelected(new Set())}
        onHideOrRestore={hideOrRestore}
        onPermanentlyDelete={() => void permanentlyDelete()}
        onExtractTranscripts={() => void extractTranscripts([...selected])}
        onAnalyzeFull={() => void analyzeFull([...selected])}
        onOpenAddProject={openAddProjectDialog}
        onAnalyze={() => void analyze([...selected])}
      />

      {/* 6. 加入研究项目弹窗 */}
      <AddProjectDialog
        open={addProjectOpen}
        selectedCount={selected.size}
        projects={projects.data?.items || []}
        mode={addProjectMode}
        projectId={projectId}
        newTitle={newProjectTitle}
        newGoal={newProjectGoal}
        projectsError={projectsError}
        submitting={submitting}
        onClose={closeAddProjectDialog}
        onModeChange={(nextMode) => {
          setAddProjectMode(nextMode);
          setProjectsError("");
        }}
        onSelectProject={setProjectId}
        onNewTitleChange={setNewProjectTitle}
        onNewGoalChange={setNewProjectGoal}
        onSubmit={() => void addToProject()}
      />

      {/* 7. 视频预览模态窗 */}
      {preview && (
        <Preview
          video={preview}
          onClose={() => setPreview(undefined)}
          onAnalyze={(video) => void analyze([video.id])}
          onRemix={setRemixVideo}
        />
      )}

      {/* 8. 单视频仿写分镜模态窗 */}
      {remixVideo && (
        <RemixScriptModal
          video={remixVideo}
          onClose={() => setRemixVideo(undefined)}
        />
      )}
    </div>
  );
}
