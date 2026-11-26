import { useEffect, useRef, useState } from "react";
import { go, runStatusLabel, useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Empty, ErrorBanner } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type {
  AgentRunDetail,
  ProjectDetail,
  PromptTemplate,
} from "../../shared/types";
import { MessageBubble, ProposalConfirm, toolNames } from "./messages";

export function ChatColumn({
  project,
  run,
  onEditGoal,
}: {
  project: ProjectDetail;
  run: AgentRunDetail | null;
  onEditGoal?: () => void;
}) {
  const { refresh, notify } = useWorkbench();
  const templates = useResource<{ items: PromptTemplate[] }>(
    "/api/prompt-templates",
  );
  const [templateId, setTemplateId] = useState("");
  const [variables, setVariables] = useState<Record<string, string>>({});
  const [composingNew, setComposingNew] = useState(false);
  const selectedTemplate = templates.data?.items.find(
    (item) => item.id === templateId,
  );
  const variableNames = [
    ...new Set(
      [...(selectedTemplate?.text.matchAll(/\{\{([^}]+)\}\}/g) || [])].map(
        (match) => match[1].trim(),
      ),
    ),
  ].filter((name) => name !== "研究目标");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const messages = run?.messages || [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, run?.status]);

  // 如果外部切换到新创建的 run，自动退出新建引导态
  useEffect(() => {
    if (run && ["queued", "running", "waiting_for_input"].includes(run.status)) {
      setComposingNew(false);
    }
  }, [run?.id, run?.status]);

  async function send() {
    const content = input.trim();
    if (!content || busy || !run) return;
    setBusy(true);
    setError("");
    setInput("");
    try {
      await api(`/api/runs/${encodeURIComponent(run.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
      refresh();
    } catch (err) {
      setInput(content);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function startRun() {
    setBusy(true);
    setError("");
    try {
      if (!project.goal.trim()) throw new Error("请先填写项目研究目标。");
      await api(`/api/projects/${encodeURIComponent(project.id)}/runs`, {
        method: "POST",
        body: JSON.stringify({
          goal: project.goal.trim(),
          templateId: templateId || undefined,
          variables: { 研究目标: project.goal.trim(), ...variables },
        }),
      });
      setComposingNew(false);
      refresh();
      notify("Agent 已开始工作。");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function pauseRun() {
    if (busy || !run) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/runs/${encodeURIComponent(run.id)}/cancel`, {
        method: "POST",
        body: "{}",
      });
      refresh();
      notify("已暂停 Agent 执行。");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function resumePausedRun() {
    if (busy || !run) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/runs/${encodeURIComponent(run.id)}/resume`, {
        method: "POST",
        body: "{}",
      });
      refresh();
      notify("Agent 已恢复执行。");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmProposal(type: string, id: string, accepted: boolean) {
    if (busy || !run) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/runs/${encodeURIComponent(run.id)}/confirmations`, {
        method: "POST",
        body: JSON.stringify({ proposalType: type, proposalId: id, accepted }),
      });
      refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function retryRun() {
    if (busy || !run) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/runs/${encodeURIComponent(run.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          content: "上一轮未正常结束，请检查前置条件与字数限制，继续完成分析或创作。",
        }),
      });
      refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const tools = run?.toolCalls || [];
  const runningTool = [...tools]
    .reverse()
    .find((call) => call.status === "running");
  const isExecuting = Boolean(
    run && ["queued", "running"].includes(run.status),
  );
  const showStartView = !run || composingNew;
  const hasGoal = Boolean(project.goal.trim());
  const hasMaterials = project.materials.length > 0;

  const activeProgressText = runningTool
    ? `正在执行：${toolNames[runningTool.tool] || runningTool.tool}（第 ${Math.max(1, run?.rounds || 1)} 轮）…`
    : run?.status === "queued"
      ? "正在排队等待 Agent 启动…"
      : `Agent 正在思考与分析（第 ${Math.max(1, run?.rounds || 1)} 轮）…`;

  return (
    <section className="chat-column">
      <div className="chat-head">
        <h2>对话与执行</h2>
        <div className="chat-head-actions">
          {run && !composingNew && (
            <span className={`task-state ${run.status}`}>
              <Icon
                name={
                  run.status === "running" || run.status === "queued"
                    ? "refresh"
                    : run.status === "waiting_for_input"
                      ? "clock"
                      : run.status === "cancelled"
                        ? "info"
                        : "check"
                }
              />
              {runStatusLabel(run.status)}
            </span>
          )}
          {run && isExecuting && (
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void pauseRun()}
              title="暂停当前 Agent 执行，已分析产物会保留"
            >
              暂停
            </button>
          )}
          {run && !isExecuting && !composingNew && (
            <button
              type="button"
              className="btn small quiet"
              disabled={busy}
              onClick={() => {
                setError("");
                setComposingNew(true);
              }}
              title="基于当前项目目标开启一轮全新对话"
            >
              新对话
            </button>
          )}
          {run && composingNew && (
            <button
              type="button"
              className="btn small quiet"
              onClick={() => setComposingNew(false)}
            >
              返回当前对话
            </button>
          )}
        </div>
      </div>

      <ErrorBanner error={error} />

      {showStartView ? (
        <div className="chat-start-panel">
          <div className="chat-template-box">
            <label className="form-field">
              <span>本轮提示词模板</span>
              <select
                className="select-input"
                value={templateId}
                onChange={(e) => {
                  setTemplateId(e.target.value);
                  setVariables({});
                }}
              >
                <option value="">直接使用项目研究目标</option>
                {templates.data?.items
                  .filter((item) => item.kind === "user")
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · v{item.currentVersion}
                    </option>
                  ))}
              </select>
            </label>
            {variableNames.map((name) => (
              <label key={name} className="form-field">
                <span>{name}</span>
                <input
                  value={variables[name] || ""}
                  onChange={(e) =>
                    setVariables((value) => ({
                      ...value,
                      [name]: e.target.value,
                    }))
                  }
                  placeholder="可留空，Agent 将询问补充"
                />
              </label>
            ))}
            {selectedTemplate && (
              <details className="chat-template-preview">
                <summary className="text-button">查看模板内容</summary>
                <pre className="json-view">{selectedTemplate.text}</pre>
              </details>
            )}
          </div>

          <div className="chat-empty">
            <Empty
              title={composingNew ? "开启新一轮对话" : "开始研究"}
              icon="agent"
            >
              <p>
                Agent 会检查项目素材、展示工作计划、按需调用分析工具并协助生成分镜脚本。
              </p>
              {!hasMaterials ? (
                <div className="chat-missing-goal">
                  <p className="field-help">
                    当前项目还没有视频素材，请先在右侧「素材」面板点击「加入视频」，再启动 Agent 分析。
                  </p>
                  {!hasGoal && onEditGoal && (
                    <button
                      type="button"
                      className="btn"
                      onClick={onEditGoal}
                    >
                      <Icon name="edit" />
                      填写研究目标
                    </button>
                  )}
                </div>
              ) : hasGoal ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void startRun()}
                >
                  {busy ? "启动中…" : "开始 Agent 对话"}
                </button>
              ) : (
                <div className="chat-missing-goal">
                  <p className="field-help">
                    当前项目还没有设置研究目标，补充目标后即可启动 Agent。
                  </p>
                  {onEditGoal && (
                    <button
                      type="button"
                      className="btn primary"
                      onClick={onEditGoal}
                    >
                      <Icon name="edit" />
                      填写研究目标
                    </button>
                  )}
                </div>
              )}
            </Empty>
          </div>
        </div>
      ) : (
        <>
          <div className="chat-scroll">
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
            {!!tools.length && (
              <details
                className="agent-tools-collapse"
                open={run?.status === "failed"}
              >
                <summary>
                  <Icon name="plug" />
                  工具执行记录 ({tools.length})
                </summary>
                <div className="agent-tools-list">
                  {tools.map((call) => (
                    <div
                      key={call.id}
                      className={`tool-call-row ${call.status === "failed" ? "failed" : ""}`}
                    >
                      <span className="tool-call-name">
                        {toolNames[call.tool] || call.tool}
                      </span>
                      <span
                        className={`tool-call-status ${call.status}`}
                        title={call.error || ""}
                      >
                        {call.status === "completed"
                          ? "✓ 完成"
                          : call.status === "failed"
                            ? `✕ 失败：${call.error || ""}`
                            : call.status === "running"
                              ? "执行中…"
                              : call.status}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            )}
            <div ref={bottomRef} />
          </div>

          <ProposalConfirm
            run={run}
            busy={busy}
            onConfirm={(type, id) => void confirmProposal(type, id, true)}
            onReject={(type, id) => void confirmProposal(type, id, false)}
          />

          {run.status === "failed" && (
            <div className="chat-alert-banner is-failed">
              <div className="chat-alert-content">
                <Icon name="error" />
                <span className="chat-alert-text">
                  {run.error || "Agent 执行中断。"}
                </span>
              </div>
              <button
                type="button"
                className="btn retry-btn"
                disabled={busy}
                onClick={() => void retryRun()}
                title="重新向 Agent 请求继续"
              >
                <Icon name="refresh" />
                重试本轮
              </button>
            </div>
          )}

          {run.status === "cancelled" && (
            <div className="chat-alert-banner is-paused">
              <div className="chat-alert-content">
                <Icon name="info" />
                <span className="chat-alert-text">
                  Agent 已暂停。可点击右侧按钮继续，或在下方输入新指令调整方向。
                </span>
              </div>
              <button
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={() => void resumePausedRun()}
              >
                继续执行
              </button>
            </div>
          )}

          {(run.status === "completed" || run.status === "partial") && (
            <div className="chat-alert-banner is-success">
              <div className="chat-alert-content">
                <Icon name="check" />
                <span>
                  本轮{run.status === "partial" ? "部分" : ""}
                  已完成，可在下方输入新要求继续对话。
                </span>
              </div>
            </div>
          )}

          <div className="chat-input">
            {isExecuting ? (
              <div className="chat-running-bar">
                <div className="chat-running-info">
                  <span className="chat-running-text">{activeProgressText}</span>
                  {runningTool &&
                    [
                      "requestTranscription",
                      "requestVideoAnalysis",
                      "getTaskStatus",
                    ].includes(runningTool.tool) && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => go("tasks")}
                      >
                        查看分析任务
                      </button>
                    )}
                </div>
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => void pauseRun()}
                >
                  {busy ? "暂停中…" : "暂停"}
                </button>
              </div>
            ) : (
              <>
                <textarea
                  className="chat-textarea"
                  rows={2}
                  value={input}
                  maxLength={6000}
                  disabled={busy}
                  placeholder={
                    run.status === "waiting_for_input"
                      ? "补充说明或修改意见（Enter 发送，Shift+Enter 换行）"
                      : run.status === "cancelled"
                        ? "输入新要求调整方向后发送，或直接点击上方「继续执行」"
                        : "提出新要求，例如：把开头改得更直接（Enter 发送，Shift+Enter 换行）"
                  }
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn primary chat-send-btn"
                  disabled={busy || !input.trim()}
                  onClick={() => void send()}
                  aria-label="发送消息"
                >
                  <Icon name="send" />
                </button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
