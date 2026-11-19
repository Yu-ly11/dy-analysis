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
function ProjectRow({ project }: { project: ResearchProject }) {
  return (
    <button
      className="project-row"
      onClick={() => go(`project/${encodeURIComponent(project.id)}`)}
    >
      <div>
        <h3>{project.title}</h3>
        <p className="field-help">{project.goal || "还没有填写研究目标"}</p>
      </div>
      <span className="subtle-tag">{project.videoCount ?? 0} 条素材</span>
      <span className="field-help">{date(project.updatedAt)}</span>
      <Icon name="chevron" />
    </button>
  );
}

export function Projects() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{ items: ResearchProject[] }>(
    "/api/projects",
  );
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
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
      </div>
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
          <button
            className="btn primary"
            disabled={busy || !title.trim()}
            onClick={() => void create()}
          >
            <Icon name="agent" />
            创建项目
          </button>
        </div>
      </div>
      <ErrorBanner error={error} />
      {loading && !data ? (
        <Loading />
      ) : !data?.items.length ? (
        <Empty title="还没有研究项目" icon="agent">
          <p>
            创建项目后加入素材，Agent
            会围绕目标调用工具并生成有来源的比较与脚本。
          </p>
        </Empty>
      ) : (
        <div className="project-list">
          {data.items.map((project) => (
            <ProjectRow key={project.id} project={project} />
          ))}
        </div>
      )}
    </>
  );
}

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const { data, error, loading } = useResource<ProjectDetail>(
    `/api/projects/${encodeURIComponent(projectId)}`,
  );
  const [tab, setTab] = useState<"materials" | "comparisons" | "scripts">(
    "materials",
  );
  const { refresh } = useWorkbench();
  const runDetail = useResource<AgentRunDetail>(
    data?.run ? `/api/runs/${encodeURIComponent(data.run.id)}` : null,
  );
  useEffect(() => {
    if (
      !data?.run ||
      !["queued", "running", "waiting_for_input"].includes(data.run.status)
    )
      return;
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [data?.run?.status, data?.run?.id, refresh]);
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
          <p className="page-description">{data?.goal}</p>
        </div>
        <div className="heading-actions">
          <button className="btn" onClick={() => setTab("scripts")}>
            <Icon name="script" />
            查看脚本
          </button>
          <button className="btn" onClick={() => setTab("comparisons")}>
            <Icon name="compare" />
            比较报告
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
          <ChatColumn project={data} run={runDetail.data || null} />
          <section className="project-panels">
            <div className="toolbar">
              <div className="status-tabs">
                <button
                  className={`status-tab ${tab === "materials" ? "active" : ""}`}
                  onClick={() => setTab("materials")}
                >
                  素材
                </button>
                <button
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
            ) : tab === "comparisons" ? (
              <ComparisonPanel project={data} />
            ) : (
              <ScriptPanel project={data} />
            )}
            {!!data.briefs.length && (
              <div className="panel">
                <div className="panel-head">
                  <h2>创作要求 Brief</h2>
                </div>
                {data.briefs.map((brief) => (
                  <details key={brief.id} className="comparison-card">
                    <summary>
                      <strong>v{brief.version}</strong>
                      <span
                        className={`subtle-tag ${brief.status === "confirmed" ? "done" : ""}`}
                      >
                        {brief.status === "confirmed"
                          ? "已确认"
                          : brief.status === "proposed"
                            ? "待确认"
                            : "已废弃"}
                      </span>
                    </summary>
                    <pre className="json-view">
                      {JSON.stringify(brief.content, null, 1)}
                    </pre>
                  </details>
                ))}
              </div>
            )}
            {!!data.outlines.length && (
              <div className="panel">
                <div className="panel-head">
                  <h2>内容结构 Outline</h2>
                </div>
                {data.outlines.map((outline) => (
                  <details key={outline.id} className="comparison-card">
                    <summary>
                      <strong>v{outline.version}</strong>
                      <span
                        className={`subtle-tag ${outline.status === "confirmed" ? "done" : ""}`}
                      >
                        {outline.status === "confirmed"
                          ? "已确认"
                          : outline.status === "proposed"
                            ? "待确认"
                            : "已废弃"}
                      </span>
                    </summary>
                    <pre className="json-view">
                      {JSON.stringify(outline.content, null, 1)}
                    </pre>
                  </details>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
