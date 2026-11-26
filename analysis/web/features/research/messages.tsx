import { type ReactNode } from "react";
import { date } from "../../app/state";
import { Icon } from "../../shared/icons";
import type { AgentRunDetail } from "../../shared/types";
export const toolNames: Record<string, string> = {
  listProjectMaterials: "检查项目素材",
  getVideoArtifacts: "读取视频资料",
  requestTranscription: "提取口播文案",
  requestVideoAnalysis: "分析视频画面与钩子",
  getTaskStatus: "查询分析任务进度",
  compareProjectVideos: "多视频横向对比",
  proposeCreativeBrief: "起草创作要求提案",
  proposeOutline: "起草内容结构提案",
  generateScriptDraft: "生成分镜脚本",
  proposeScriptPatch: "局部修改分镜脚本",
};

export function formatInlineText(text: string) {
  const parts: ReactNode[] = [];
  const regex = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let lastIndex = 0;
  let match;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    if (match[2]) {
      parts.push(<strong key={key++}>{match[2]}</strong>);
    } else if (match[3]) {
      parts.push(
        <code key={key++} className="inline-code">
          {match[3]}
        </code>,
      );
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts.length ? parts : text;
}

export function MarkdownView({ content }: { content: string }) {
  if (!content) return null;
  const blocks = content.split(/\n{2,}/);
  return (
    <div className="markdown-body">
      {blocks.map((block, bIdx) => {
        const lines = block
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        if (!lines.length) return null;
        const isOrderedList = lines.every((line) => /^\d+[\.、]\s+/.test(line));
        if (isOrderedList) {
          return (
            <ol key={bIdx} className="md-ol">
              {lines.map((line, lIdx) => {
                const clean = line.replace(/^\d+[\.、]\s+/, "");
                return <li key={lIdx}>{formatInlineText(clean)}</li>;
              })}
            </ol>
          );
        }
        const isUnorderedList = lines.every((line) => /^[-*•]\s+/.test(line));
        if (isUnorderedList) {
          return (
            <ul key={bIdx} className="md-ul">
              {lines.map((line, lIdx) => {
                const clean = line.replace(/^[-*•]\s+/, "");
                return <li key={lIdx}>{formatInlineText(clean)}</li>;
              })}
            </ul>
          );
        }
        return (
          <p key={bIdx} className="md-p">
            {lines.map((line, lIdx) => (
              <span key={lIdx}>
                {formatInlineText(line)}
                {lIdx < lines.length - 1 && <br />}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export function ProposalContentView({ data }: { data: any }) {
  if (!data || typeof data !== "object") {
    return <p className="proposal-field">{String(data)}</p>;
  }
  const entries = Object.entries(data);
  return (
    <div className="proposal-view">
      <div className="proposal-grid">
        {entries.map(([key, val]) => {
          if (
            (key === "待补充项" ||
              key.includes("待补充") ||
              key.includes("待确认")) &&
            Array.isArray(val)
          ) {
            return (
              <div key={key} className="proposal-item-full proposal-todo-box">
                <div className="proposal-todo-title">
                  <Icon name="info" />
                  <strong>{key}：</strong>
                </div>
                <ul>
                  {val.map((item, idx) => (
                    <li key={idx}>{String(item)}</li>
                  ))}
                </ul>
              </div>
            );
          }
          if (Array.isArray(val)) {
            return (
              <div key={key} className="proposal-item-full">
                <strong>{key}：</strong>
                <ul className="proposal-list">
                  {val.map((item, idx) => (
                    <li key={idx}>
                      {typeof item === "object"
                        ? JSON.stringify(item)
                        : String(item)}
                    </li>
                  ))}
                </ul>
              </div>
            );
          }
          return (
            <div key={key} className="proposal-field-row">
              <span className="proposal-label">{key}：</span>
              <span className="proposal-val">{String(val)}</span>
            </div>
          );
        })}
      </div>
      <details className="proposal-raw-json">
        <summary className="text-button">查看原始 JSON 数据</summary>
        <pre className="json-view">{JSON.stringify(data, null, 2)}</pre>
      </details>
    </div>
  );
}

export function MessageBubble({
  message,
}: {
  message: {
    id: string;
    role: string;
    kind: string;
    content: Record<string, unknown>;
    createdAt: number;
  };
}) {
  if (message.kind === "plan")
    return (
      <div className="agent-plan">
        <Icon name="target" />
        <div>
          <strong>工作计划</strong>
          <ol>
            {((message.content.steps as string[]) || []).map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </div>
      </div>
    );
  if (message.kind === "notice") {
    const notice = message.content as {
      tool?: string;
      result?: Record<string, unknown>;
      error?: string;
      confirmed?: string;
      rejected?: string;
    };
    if (notice.confirmed)
      return (
        <div className="agent-notice">
          <Icon name="check" />
          已确认：{notice.confirmed}
        </div>
      );
    if (notice.rejected)
      return (
        <div className="agent-notice">
          <Icon name="info" />
          已拒绝：{notice.rejected}
        </div>
      );
    if (notice.tool) {
      const toolCn = toolNames[notice.tool] || notice.tool;
      return (
        <div
          className={`agent-notice tool-notice ${notice.error ? "is-error" : ""}`}
        >
          <Icon name={notice.error ? "error" : "check"} />
          {toolCn} {notice.error ? `执行失败：${notice.error}` : "已完成"}
        </div>
      );
    }
    return null;
  }
  if (message.kind === "proposal") {
    const p = message.content as any;
    const typeLabel =
      p.proposalType === "brief" ? "创作要求 (Brief)" : "内容结构 (Outline)";
    return (
      <div className="agent-notice proposal-ready">
        <Icon name="spark" />
        <div>
          <strong>已起草{typeLabel}提案</strong>
          <p className="field-help">
            请在下方核对提案要点并确认，也可以直接在输入框继续沟通修改。
          </p>
        </div>
      </div>
    );
  }
  const text =
    typeof message.content === "string"
      ? message.content
      : String((message.content as { text?: string })?.text || "");
  return (
    <div
      className={`agent-message ${message.role === "user" ? "from-user" : "from-agent"}`}
    >
      <Icon name={message.role === "user" ? "send" : "agent"} />
      <div className="message-body">
        <MarkdownView content={text} />
      </div>
      <small>{date(message.createdAt)}</small>
    </div>
  );
}

export function ProposalConfirm({
  run,
  busy = false,
  onConfirm,
  onReject,
}: {
  run: AgentRunDetail;
  busy?: boolean;
  onConfirm: (type: string, id: string, accepted: boolean) => void;
  onReject: (type: string, id: string, accepted: boolean) => void;
}) {
  if (run.status !== "waiting_for_input") return null;
  const proposal = [...run.messages]
    .reverse()
    .find((message) => message.kind === "proposal");
  if (!proposal) return null;
  const content = proposal.content as {
    proposalType?: string;
    proposalId?: string;
    result?: Record<string, unknown>;
  };
  if (!content.proposalId) return null;
  const resultData = content.result?.content || content.result;
  const typeLabel = content.proposalType === "brief" ? "创作要求" : "内容结构";
  return (
    <div className="proposal-bar">
      <div className="proposal-main">
        <div className="proposal-top-line">
          <Icon name="info" />
          <div>
            <strong>Agent 提交了{typeLabel}提案，等待你的确认</strong>
            <p className="field-help">
              请核对要点。确认后 Agent
              将据此继续推进；若有任何调整，可直接在下方输入修改意见。
            </p>
          </div>
        </div>
        <div className="proposal-card-box">
          <ProposalContentView data={resultData} />
        </div>
      </div>
      <div className="proposal-actions">
        <button
          className="btn"
          disabled={busy}
          onClick={() =>
            onReject(content.proposalType!, content.proposalId!, false)
          }
        >
          拒绝
        </button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={() =>
            onConfirm(content.proposalType!, content.proposalId!, true)
          }
        >
          {busy ? "提交中…" : "确认提案"}
        </button>
      </div>
    </div>
  );
}
