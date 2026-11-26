import { useEffect, useState } from "react";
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
  AgentRunDetail,
  ProjectDetail,
  ResearchProject,
} from "../../shared/types";
import { ScriptPanel } from "../scripts/script-panel";
import { ChatColumn } from "./chat-panel";
import { ComparisonPanel } from "./comparison-panel";
import { MaterialsPanel } from "./materials-panel";
import { ProposalContentView } from "./messages";

function ProjectRow({
  project,
  isSelected,
  onToggle,
}: {
  project: ResearchProject;
  isSelected: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <div
      className={`project-row ${isSelected ? "selected" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => go(`project/${encodeURIComponent(project.id)}`)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          go(`project/${encodeURIComponent(project.id)}`);
        }
      }}
    >
      <label
        className="project-check-wrap"
        title="勾选此项目进行批量操作"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => onToggle(project.id)}
        />
      </label>
      <div className="project-row-main">
        <h3>{project.title}</h3>
        <p className="field-help">{project.goal || "还没有填写研究目标"}</p>
      </div>
      <div className="project-row-meta">
        <span className="subtle-tag">{project.videoCount ?? 0} 条素材</span>
        <span className="field-help">{date(project.updatedAt)}</span>
        <Icon name="chevron" />
      </div>
    </div>
  );
}

export function Projects() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{ items: ResearchProject[] }>(
    "/api/projects",
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDeleteConfirmOpen, setBatchDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const projects = data?.items || [];
  const isAllSelected =
    projects.length > 0 && projects.every((p) => selectedIds.includes(p.id));
  const showCreatePanel = createOpen || (!loading && projects.length === 0);

  function toggleSelectAll() {
    if (isAllSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(projects.map((p) => p.id));
    }
  }

  function toggleProject(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleBatchDelete() {
    if (!selectedIds.length) return;
    setDeleting(true);
    setActionError("");
    try {
      await Promise.all(
        selectedIds.map((id) =>
          api(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
        ),
      );
      setSelectedIds([]);
      setBatchDeleteConfirmOpen(false);
      refresh();
      notify("已批量删除选中的研究项目。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setDeleting(false);
    }
  }

  async function create() {
    setBusy(true);
    setActionError("");
    try {
      const project = await api<ResearchProject>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ title: title.trim(), goal: goal.trim() }),
      });
      setTitle("");
      setGoal("");
      setCreateOpen(false);
      refresh();
      notify("研究项目已创建。");
      go(`project/${encodeURIComponent(project.id)}`);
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
          <h1>研究项目</h1>
          <p className="page-description">
            围绕明确目标让 Agent
            检查资料、调用工具、比较多条视频并协助创作脚本。
          </p>
        </div>
        {projects.length > 0 && (
          <div className="heading-actions">
            <button
              type="button"
              className={`btn ${createOpen ? "" : "primary"}`}
              onClick={() => setCreateOpen((open) => !open)}
            >
              <Icon name={createOpen ? "close" : "agent"} />
              <span>{createOpen ? "收起新建" : "+ 新建研究项目"}</span>
            </button>
          </div>
        )}
      </div>

      {showCreatePanel && (
        <div className="project-create settings-panel">
          <h2>新建研究项目</h2>
          <ErrorBanner error={actionError} />
          <label className="form-field">
            <span>标题</span>
            <input
              value={title}
              maxLength={200}
              placeholder="例如：美妆工具口播研究"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>研究目标</span>
            <textarea
              value={goal}
              maxLength={4000}
              placeholder="例如：比较这些视频如何介绍美妆工具，并帮我做一条面向新手的口播脚本。"
              onChange={(event) => setGoal(event.target.value)}
            />
          </label>
          <div className="form-actions">
            {projects.length > 0 && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={busy || !title.trim()}
              onClick={() => void create()}
            >
              <Icon name="agent" />
              {busy ? "创建中…" : "创建项目"}
            </button>
          </div>
        </div>
      )}

      <ErrorBanner error={error} />
      {loading && !data ? (
        <Loading />
      ) : !projects.length ? (
        <Empty title="还没有研究项目" icon="agent">
          <p>
            创建项目后加入素材，Agent
            会围绕目标调用工具并生成有来源的比较与脚本。
          </p>
        </Empty>
      ) : (
        <>
          <div className="project-list-toolbar">
            <label className="project-select-all" title="全选所有研究项目">
              <input
                type="checkbox"
                checked={isAllSelected}
                onChange={toggleSelectAll}
              />
              <span>全选项目 ({projects.length})</span>
            </label>
          </div>
          <div className="project-list">
            {projects.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                isSelected={selectedIds.includes(project.id)}
                onToggle={toggleProject}
              />
            ))}
          </div>
        </>
      )}

      {/* 批量删除多项目弹窗 */}
      {batchDeleteConfirmOpen && (
        <dialog
          className="confirm-dialog"
          open
          onCancel={() => setBatchDeleteConfirmOpen(false)}
        >
          <div className="dialog-head">
            <h2>批量删除研究项目</h2>
            <button
              className="icon-button"
              onClick={() => setBatchDeleteConfirmOpen(false)}
              aria-label="关闭"
            >
              <Icon name="close" />
            </button>
          </div>
          <p className="dialog-body-text">
            确定要彻底批量删除选中的 <strong>{selectedIds.length}</strong>{" "}
            个研究项目吗？
          </p>
          <p className="field-help">
            所选项目内的 Agent
            对话记录、比较分析与生成脚本将被一并移除，关联视频素材仍保留在视频库中。
          </p>
          <div className="dialog-actions">
            <button
              className="btn"
              disabled={deleting}
              onClick={() => setBatchDeleteConfirmOpen(false)}
            >
              取消
            </button>
            <button
              className="btn danger"
              disabled={deleting}
              onClick={() => void handleBatchDelete()}
            >
              {deleting
                ? "正在批量删除..."
                : `彻底批量删除 (${selectedIds.length})`}
            </button>
          </div>
        </dialog>
      )}

      {/* 底部悬浮批量操作栏 */}
      {selectedIds.length > 0 && (
        <aside className="selection-bar" aria-label="项目批量操作">
          <div className="selection-summary">
            <span className="selection-count">
              已选中 <strong>{selectedIds.length}</strong> 个研究项目
            </span>
          </div>
          <div className="selection-actions">
            <button
              type="button"
              className="btn quiet"
              onClick={() => setSelectedIds([])}
            >
              取消选择
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => setBatchDeleteConfirmOpen(true)}
            >
              <Icon name="trash" />
              <span>批量删除 ({selectedIds.length})</span>
            </button>
          </div>
        </aside>
      )}
    </>
  );
}

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const { data, error, loading } = useResource<ProjectDetail>(
    `/api/projects/${encodeURIComponent(projectId)}`,
  );
  const [tab, setTab] = useState<
    "materials" | "planning" | "comparisons" | "scripts"
  >("materials");
  const { refresh, notify, streamReady } = useWorkbench();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // 编辑项目标题与研究目标弹窗
  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editGoal, setEditGoal] = useState("");
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  function openEditDialog() {
    if (!data) return;
    setEditTitle(data.title);
    setEditGoal(data.goal || "");
    setEditError("");
    setEditOpen(true);
  }

  async function saveEdit() {
    if (!editTitle.trim() || savingEdit) return;
    setSavingEdit(true);
    setEditError("");
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PUT",
        body: JSON.stringify({
          title: editTitle.trim(),
          goal: editGoal.trim(),
        }),
      });
      setEditOpen(false);
      refresh();
      notify("项目信息已更新。");
    } catch (err) {
      setEditError(errorText(err));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDeleteDetail() {
    setDeleting(true);
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "DELETE",
      });
      refresh();
      notify("研究项目已删除。");
      go("projects");
    } catch (err) {
      notify(errorText(err));
    } finally {
      setDeleting(false);
    }
  }

  const runDetail = useResource<AgentRunDetail>(
    data?.run ? `/api/runs/${encodeURIComponent(data.run.id)}` : null,
  );

  // 仅在 SSE 断开时启用降级轮询，避免正常连接下无谓全量刷新
  useEffect(() => {
    if (
      streamReady ||
      !data?.run ||
      !["queued", "running", "waiting_for_input"].includes(data.run.status)
    )
      return;
    const timer = setInterval(refresh, 2500);
    return () => clearInterval(timer);
  }, [data?.run?.status, data?.run?.id, streamReady, refresh]);

  const planningCount =
    (data?.briefs.length || 0) + (data?.outlines.length || 0);

  return (
    <>
      <button className="back-button" onClick={() => goBack("projects")}>
        <Icon name="back" />
        {getBackLabel("projects")}
      </button>
      <div className="page-heading detail-heading">
        <div>
          <h1>{data?.title || "研究项目"}</h1>
          <div className="detail-meta">
            {data && (
              <>
                <span>创建于 {date(data.createdAt)}</span>
                <span className="subtle-tag">
                  {data.materials.length} 条素材
                </span>
              </>
            )}
          </div>
          <p className="page-description">
            {data?.goal || "尚未填写研究目标，点击右上角「编辑目标」即可补充。"}
          </p>
        </div>
        <div className="heading-actions">
          {data && (
            <button type="button" className="btn" onClick={openEditDialog}>
              <Icon name="edit" />
              编辑目标
            </button>
          )}
          <button
            type="button"
            className="btn danger"
            onClick={() => setConfirmDelete(true)}
            title="彻底删除此研究项目"
          >
            <Icon name="trash" />
            删除项目
          </button>
        </div>
      </div>
      <ErrorBanner error={error || runDetail.error} />
      {loading && !data ? (
        <Loading />
      ) : !data ? (
        <Empty title="找不到这个项目">
          <button className="btn" onClick={() => go("projects")}>
            返回项目列表
          </button>
        </Empty>
      ) : (
        <div className="project-layout">
          <ChatColumn
            project={data}
            run={runDetail.data || null}
            onEditGoal={openEditDialog}
          />
          <section className="project-panels">
            <div className="toolbar">
              <div className="status-tabs">
                <button
                  type="button"
                  className={`status-tab ${tab === "materials" ? "active" : ""}`}
                  onClick={() => setTab("materials")}
                >
                  素材
                </button>
                <button
                  type="button"
                  className={`status-tab ${tab === "planning" ? "active" : ""}`}
                  onClick={() => setTab("planning")}
                >
                  创作规划
                  {planningCount > 0 && (
                    <span className="tab-number">{planningCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  className={`status-tab ${tab === "comparisons" ? "active" : ""}`}
                  onClick={() => setTab("comparisons")}
                >
                  比较报告
                  {data.comparisons.length > 0 && (
                    <span className="tab-number">
                      {data.comparisons.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`status-tab ${tab === "scripts" ? "active" : ""}`}
                  onClick={() => setTab("scripts")}
                >
                  脚本
                  {data.scripts.length > 0 && (
                    <span className="tab-number">{data.scripts.length}</span>
                  )}
                </button>
              </div>
            </div>
            {tab === "materials" ? (
              <MaterialsPanel project={data} />
            ) : tab === "planning" ? (
              <div className="panel">
                <div className="panel-head">
                  <h2>创作规划（Brief 与内容结构）</h2>
                </div>
                {!data.briefs.length && !data.outlines.length ? (
                  <p className="field-help">
                    还没有创作要求或内容结构。在左侧启动 Agent
                    后，会先梳理 Brief 与内容结构供你确认。
                  </p>
                ) : (
                  <div className="planning-sections">
                    {!!data.briefs.length && (
                      <div className="planning-group">
                        <h3 className="planning-group-title">
                          创作要求 Brief
                        </h3>
                        {data.briefs.map((brief) => (
                          <details
                            key={brief.id}
                            className="comparison-card"
                            open={brief.status !== "superseded"}
                          >
                            <summary>
                              <strong>v{brief.version}</strong>
                              <span
                                className={`subtle-tag ${brief.status === "confirmed" ? "done" : ""}`}
                              >
                                {brief.status === "confirmed"
                                  ? "已确认"
                                  : brief.status === "proposed"
                                    ? "待确认"
                                    : "已替代"}
                              </span>
                            </summary>
                            <div className="planning-card-body">
                              <ProposalContentView data={brief.content} />
                            </div>
                          </details>
                        ))}
                      </div>
                    )}
                    {!!data.outlines.length && (
                      <div className="planning-group">
                        <h3 className="planning-group-title">
                          内容结构 Outline
                        </h3>
                        {data.outlines.map((outline) => (
                          <details
                            key={outline.id}
                            className="comparison-card"
                            open={outline.status !== "superseded"}
                          >
                            <summary>
                              <strong>v{outline.version}</strong>
                              <span
                                className={`subtle-tag ${outline.status === "confirmed" ? "done" : ""}`}
                              >
                                {outline.status === "confirmed"
                                  ? "已确认"
                                  : outline.status === "proposed"
                                    ? "待确认"
                                    : "已替代"}
                              </span>
                            </summary>
                            <div className="planning-card-body">
                              <ProposalContentView data={outline.content} />
                            </div>
                          </details>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : tab === "comparisons" ? (
              <ComparisonPanel project={data} />
            ) : (
              <ScriptPanel project={data} />
            )}
          </section>
        </div>
      )}

      {/* 编辑项目标题与研究目标弹窗 */}
      {editOpen && data && (
        <dialog
          className="dialog"
          open
          onCancel={() => {
            if (!savingEdit) setEditOpen(false);
          }}
        >
          <div className="dialog-head">
            <h2>编辑研究项目</h2>
            <button
              type="button"
              className="icon-button"
              disabled={savingEdit}
              onClick={() => setEditOpen(false)}
              aria-label="关闭"
            >
              <Icon name="close" />
            </button>
          </div>
          <ErrorBanner error={editError} />
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveEdit();
            }}
          >
            <label className="form-field">
              <span>项目标题</span>
              <input
                value={editTitle}
                maxLength={200}
                autoFocus
                disabled={savingEdit}
                onChange={(event) => setEditTitle(event.target.value)}
              />
            </label>
            <label className="form-field">
              <span>研究目标</span>
              <textarea
                className="dialog-textarea"
                rows={4}
                value={editGoal}
                maxLength={4000}
                disabled={savingEdit}
                placeholder="例如：比较这些视频的开头钩子与产品展示节奏，生成一条面向新手的口播脚本。"
                onChange={(event) => setEditGoal(event.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={savingEdit}
                onClick={() => setEditOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={savingEdit || !editTitle.trim()}
              >
                {savingEdit ? "保存中…" : "保存修改"}
              </button>
            </div>
          </form>
        </dialog>
      )}

      {confirmDelete && data && (
        <dialog
          className="confirm-dialog"
          open
          onCancel={() => setConfirmDelete(false)}
        >
          <div className="dialog-head">
            <h2>确认删除研究项目</h2>
            <button
              className="icon-button"
              onClick={() => setConfirmDelete(false)}
              aria-label="关闭"
            >
              <Icon name="close" />
            </button>
          </div>
          <p className="dialog-body-text">
            确定要彻底删除研究项目 <strong>“{data.title}”</strong> 吗？
          </p>
          <p className="field-help">
            该项目的 Agent
            对话记录、比较分析与生成脚本将被一并移除，关联素材仍保留在视频库中。
          </p>
          <div className="dialog-actions">
            <button
              className="btn"
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
            >
              取消
            </button>
            <button
              className="btn danger"
              disabled={deleting}
              onClick={() => void handleDeleteDetail()}
            >
              {deleting ? "正在删除..." : "彻底删除"}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
