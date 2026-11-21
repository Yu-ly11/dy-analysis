import { useEffect, useRef, useState } from "react";
import { runStatusLabel, useResource, useWorkbench } from "../../app/state";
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
}: {
  project: ProjectDetail;
  run: AgentRunDetail | null;
}) {
  const { refresh, notify } = useWorkbench();
  const templates = useResource<{ items: PromptTemplate[] }>(
    "/api/prompt-templates",
  );
  const [templateId, setTemplateId] = useState("");
  const [variables, setVariables] = useState<Record<string, string>>({});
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
  async function send() {
    const content = input.trim();
    if (!content || busy) return;
    setBusy(true);
    setError("");
    setInput("");
    try {
      await api(`/api/runs/${encodeURIComponent(run!.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
      refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function startRun() {
    setBusy(true);
    setError("");
    try {
      if (!project.goal) throw new Error("请先在项目设置中填写研究目标。");
      await api(`/api/projects/${encodeURIComponent(project.id)}/runs`, {
        method: "POST",
        body: JSON.stringify({
          goal: project.goal,
          templateId: templateId || undefined,
          variables: { 研究目标: project.goal, ...variables },
        }),
      });
      refresh();
      notify("Agent 已开始工作。");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function confirmProposal(type: string, id: string, accepted: boolean) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/runs/${encodeURIComponent(run!.id)}/confirmations`, {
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
  const active =
    run && ["queued", "running", "waiting_for_input"].includes(run.status);
  return (
    <section className="chat-column">
      <div className="chat-head">
        <h2>对话与执行</h2>
        {run && (
          <span className={`task-state ${run.status}`}>
            <Icon
              name={
                run.status === "running"
                  ? "refresh"
                  : run.status === "waiting_for_input"
                    ? "clock"
                    : "check"
              }
            />
            {runStatusLabel(run.status)}
          </span>
        )}
      </div>
      <ErrorBanner error={error} />
      {!run && (
        <div className="settings-panel">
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
              <option value="">直接使用研究目标</option>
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
            <details>
              <summary>查看模板</summary>
              <pre className="json-view">{selectedTemplate.text}</pre>
            </details>
          )}
        </div>
      )}
      {!run ? (
        <div className="chat-empty">
          <Empty title="开始研究" icon="agent">
            <p>Agent 会检查已有资料、展示计划、调用工具并等待真实任务结果。</p>
            <button
              className="btn primary"
              disabled={busy || !project.goal}
              onClick={() => void startRun()}
            >
              {busy ? "提交中" : "开始 Agent 对话"}
            </button>
            {!project.goal && (
              <p className="field-help">需要先填写研究目标。</p>
            )}
          </Empty>
        </div>
      ) : (
        <>
          <div className="chat-scroll">
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
            {!!tools.length && (
              <details className="agent-tools-collapse" open={run?.status === "failed"}>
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
                      <span className={`tool-call-status ${call.status}`} title={call.error || ""}>
                        {call.status === "completed"
                          ? "✓ 完成"
                          : call.status === "failed"
                            ? `✕ 失败：${call.error || ""}`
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
            onConfirm={(type, id) => void confirmProposal(type, id, true)}
            onReject={(type, id) => void confirmProposal(type, id, false)}
          />
          {run.status === "failed" && (
            <div className="chat-alert-banner is-failed">
              <div className="chat-alert-content">
                <Icon name="error" />
                <span className="chat-alert-text">{run.error || "Agent 执行中断。"}</span>
              </div>
              <button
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
          {(run.status === "completed" || run.status === "partial") && (
            <div className="chat-alert-banner is-success">
              <div className="chat-alert-content">
                <Icon name="check" />
                <span>本轮{run.status === "partial" ? "部分" : ""}已完成，可在下方输入新要求继续对话。</span>
              </div>
            </div>
          )}
          <div className="chat-input">
            {active && run.status !== "waiting_for_input" ? (
              <p className="field-help">Agent 正在执行，等待本轮结果……</p>
            ) : (
              <>
                <input
                  value={input}
                  maxLength={6000}
                  placeholder={
                    run.status === "waiting_for_input"
                      ? "补充说明或修改意见（可直接回复）"
                      : "提出新要求，例如：把开头改得更直接"
                  }
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) void send();
                  }}
                />
                <button
                  className="btn primary"
                  disabled={busy || !input.trim()}
                  onClick={() => void send()}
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
