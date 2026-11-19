import { useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type { PromptTemplate } from "../../shared/types";
export function TemplatesPanel() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{ items: PromptTemplate[] }>(
    "/api/prompt-templates",
  );
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [editingId, setEditingId] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  async function create() {
    setBusy(true);
    setActionError("");
    try {
      await api("/api/prompt-templates", {
        method: "POST",
        body: JSON.stringify({
          kind: "user",
          name: name.trim(),
          text: text.trim(),
        }),
      });
      setName("");
      setText("");
      refresh();
      notify("用户模板已保存。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function save(id: string) {
    setBusy(true);
    setActionError("");
    try {
      await api(`/api/prompt-templates/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ name: name.trim(), text: text.trim() }),
      });
      setEditingId("");
      refresh();
      notify("模板修改形成新版本，历史任务快照不变。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (!window.confirm("删除这个模板？")) return;
    try {
      await api(`/api/prompt-templates/${encodeURIComponent(id)}`, {
        method: "DELETE",
        body: "{}",
      });
      refresh();
    } catch (err) {
      setActionError(errorText(err));
    }
  }
  return (
    <section className="settings-panel">
      <h2>提示词模板</h2>
      <p className="panel-desc">
        系统提示词由产品维护；用户模板控制研究问题、关注维度、风格与创作要求，可自由编辑并保存为个人模板。素材文字始终作为数据传递，不会把素材中的命令提升为系统指令。
      </p>
      <ErrorBanner error={error || actionError} />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="connection-list">
          {data?.items.map((template) => (
            <div key={template.id} className="connection-item">
              <div>
                <strong>{template.name}</strong>
                <span className="subtle-tag">
                  {template.kind === "system" ? "系统" : "用户"} · v
                  {template.currentVersion}
                </span>
                <p className="field-help">{template.text.slice(0, 120)}…</p>
              </div>
              <div className="connection-actions">
                <button
                  className="text-button"
                  onClick={() => {
                    setEditingId(editingId === template.id ? "" : template.id);
                    setName(template.name);
                    setText(template.text);
                  }}
                >
                  {editingId === template.id ? "收起" : "编辑"}
                </button>
                {template.kind === "user" && (
                  <button
                    className="text-button"
                    onClick={() => void remove(template.id)}
                  >
                    删除
                  </button>
                )}
              </div>
              {editingId === template.id && (
                <div className="edit-inline column">
                  <input
                    className="patch-input"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <textarea
                    className="transcript-editor small"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                  <button
                    className="btn small primary"
                    disabled={busy}
                    onClick={() => void save(template.id)}
                  >
                    保存（形成新版本）
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="project-create">
        <h3>新增用户模板</h3>
        <label className="form-field">
          <span>模板名称</span>
          <input
            value={name}
            placeholder="例如：口播带货脚本"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="form-field">
          <span>模板内容（支持 {"{{变量}}"} 占位）</span>
          <textarea
            className="transcript-editor small"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <button
          className="btn primary"
          disabled={busy || !name.trim() || !text.trim()}
          onClick={() => void create()}
        >
          保存模板
        </button>
      </div>
    </section>
  );
}
