import { useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type { ServiceConnection } from "../../shared/types";

const PROVIDER_PRESETS = [
  { name: "硅基流动", baseUrl: "https://api.siliconflow.cn/v1" },
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  {
    name: "阿里云百炼",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },
  {
    name: "火山引擎方舟",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { name: "本机 Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
] as const;

const TIMEOUT_OPTIONS = [30, 60, 90, 120, 180, 300] as const;

type ProbeResult = {
  ok: boolean;
  message: string;
};

type ConnectionDraft = {
  name: string;
  baseUrl: string;
  apiKey: string;
  clearKey: boolean;
  timeoutMs: number;
};

function ConnectionEditor({
  connection,
  busy,
  onSave,
  onCancel,
  onProbe,
}: {
  connection: ServiceConnection;
  busy: boolean;
  onSave: (draft: ConnectionDraft) => Promise<void>;
  onCancel: () => void;
  onProbe: (draft: ConnectionDraft) => Promise<void>;
}) {
  const [name, setName] = useState(connection.name);
  const [baseUrl, setBaseUrl] = useState(connection.baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(connection.timeoutMs || 90000);

  const draft: ConnectionDraft = {
    name: name.trim(),
    baseUrl: baseUrl.trim(),
    apiKey: apiKey.trim(),
    clearKey,
    timeoutMs,
  };

  return (
    <div className="inline-editor-box">
      <div className="form-row">
        <label className="form-field">
          <span>名称</span>
          <input
            value={name}
            placeholder="例如：硅基流动"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="form-field">
          <span>API 地址</span>
          <input
            value={baseUrl}
            type="url"
            placeholder="https://api.example.com/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
      </div>
      <div className="form-row">
        <label className="form-field">
          <span>新 API Key</span>
          <input
            type="password"
            value={apiKey}
            disabled={clearKey}
            placeholder={
              connection.hasKey ? "留空保留原密钥" : "输入 API Key（可留空）"
            }
            autoComplete="new-password"
            onChange={(event) => setApiKey(event.target.value)}
          />
        </label>
        <label className="form-field">
          <span>超时（秒）</span>
          <select
            className="select-input"
            value={timeoutMs}
            onChange={(event) => setTimeoutMs(Number(event.target.value))}
          >
            {TIMEOUT_OPTIONS.map((value) => (
              <option key={value} value={value * 1000}>
                {value} 秒
              </option>
            ))}
          </select>
        </label>
      </div>
      {connection.hasKey && (
        <label className="check-field inline-check">
          <input
            type="checkbox"
            checked={clearKey}
            onChange={(event) => {
              setClearKey(event.target.checked);
              if (event.target.checked) setApiKey("");
            }}
          />
          <span>清除已保存的密钥</span>
        </label>
      )}
      <div className="editor-actions">
        <button
          className="btn small primary"
          disabled={busy || !draft.name || !draft.baseUrl}
          onClick={() => void onSave(draft)}
        >
          保存修改
        </button>
        <button
          className="btn small"
          disabled={busy || !draft.baseUrl}
          onClick={() => void onProbe(draft)}
        >
          测试连接
        </button>
        <button className="btn small" disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}

export function ConnectionsPanel() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{ items: ServiceConnection[] }>(
    "/api/settings/connections",
  );
  const items = data?.items || [];

  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(90000);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [probeMap, setProbeMap] = useState<Record<string, ProbeResult>>({});
  const [createProbe, setCreateProbe] = useState<ProbeResult | null>(null);

  const isCreateExpanded = showCreate || (!!data && items.length === 0);

  async function saveNew() {
    setBusy(true);
    setActionError("");
    try {
      await api("/api/settings/connections", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          timeoutMs,
        }),
      });
      setName("");
      setBaseUrl("");
      setApiKey("");
      setTimeoutMs(90000);
      setCreateProbe(null);
      setShowCreate(false);
      refresh();
      notify("服务连接已保存。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(id: string, draft: ConnectionDraft) {
    setBusy(true);
    setActionError("");
    try {
      await api(`/api/settings/connections/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({
          name: draft.name,
          baseUrl: draft.baseUrl,
          ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
          ...(draft.clearKey ? { clearKey: true } : {}),
          timeoutMs: draft.timeoutMs,
        }),
      });
      setEditingId("");
      refresh();
      notify("服务连接已更新。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function probeConnection(
    key: string,
    payload: {
      connectionId?: string;
      baseUrl?: string;
      apiKey?: string;
      timeoutMs?: number;
    },
  ) {
    setBusy(true);
    setActionError("");
    const pending: ProbeResult = { ok: true, message: "正在检测连接……" };
    if (key === "__create__") setCreateProbe(pending);
    else setProbeMap((prev) => ({ ...prev, [key]: pending }));
    try {
      const result = await api<{
        ok: boolean;
        elapsedMs: number;
        models: string[];
      }>("/api/settings/connections/models", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const sec = (result.elapsedMs / 1000).toFixed(1);
      const outcome: ProbeResult = {
        ok: true,
        message: `连接成功（${sec}秒），获取到 ${result.models.length} 个可用模型`,
      };
      if (key === "__create__") setCreateProbe(outcome);
      else setProbeMap((prev) => ({ ...prev, [key]: outcome }));
    } catch (err) {
      const outcome: ProbeResult = { ok: false, message: errorText(err) };
      if (key === "__create__") setCreateProbe(outcome);
      else setProbeMap((prev) => ({ ...prev, [key]: outcome }));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (
      !window.confirm(
        "删除这个服务连接？引用它的模型配置与用途绑定会一起移除。",
      )
    )
      return;
    setActionError("");
    try {
      await api(`/api/settings/connections/${encodeURIComponent(id)}`, {
        method: "DELETE",
        body: "{}",
      });
      if (editingId === id) setEditingId("");
      refresh();
      notify("服务连接已删除。");
    } catch (err) {
      setActionError(errorText(err));
    }
  }

  return (
    <section className="settings-panel">
      <div className="settings-panel-head">
        <div>
          <h2>1. 服务连接</h2>
          <p className="panel-desc">
            统一管理 API 地址与密钥，同一连接可被多个模型复用；密钥加密保存且不回填。
          </p>
        </div>
        {items.length > 0 && (
          <button
            className="btn small"
            onClick={() => {
              setShowCreate((prev) => !prev);
              setActionError("");
            }}
          >
            {isCreateExpanded ? "收起表单" : "+ 新增连接"}
          </button>
        )}
      </div>

      <ErrorBanner error={error || actionError} />

      {loading && !data ? (
        <Loading />
      ) : (
        <>
          {items.length > 0 && (
            <div className="connection-list">
              {items.map((connection) => {
                const probe = probeMap[connection.id];
                const isEditing = editingId === connection.id;
                return (
                  <div
                    key={connection.id}
                    className={`connection-item ${isEditing ? "editing" : ""}`}
                  >
                    <div className="connection-item-head">
                      <div className="connection-info">
                        <div className="connection-title-row">
                          <strong>{connection.name}</strong>
                          <span
                            className={`subtle-tag ${connection.hasKey ? "done" : ""}`}
                          >
                            {connection.hasKey ? "已保存密钥" : "无密钥"}
                          </span>
                        </div>
                        <p className="field-help">
                          {connection.baseUrl} · 超时{" "}
                          {Math.round(connection.timeoutMs / 1000)} 秒
                        </p>
                      </div>
                      <div className="connection-actions">
                        <button
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            void probeConnection(connection.id, {
                              connectionId: connection.id,
                            })
                          }
                        >
                          测连接
                        </button>
                        <button
                          className="text-button"
                          onClick={() => {
                            setEditingId(isEditing ? "" : connection.id);
                            setActionError("");
                          }}
                        >
                          {isEditing ? "收起" : "编辑"}
                        </button>
                        <button
                          className="text-button danger"
                          disabled={busy}
                          onClick={() => void remove(connection.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>

                    {probe && (
                      <p
                        className={`probe-feedback ${probe.ok ? "ok" : "error"}`}
                      >
                        {probe.message}
                      </p>
                    )}

                    {isEditing && (
                      <ConnectionEditor
                        key={connection.id + ":" + connection.updatedAt}
                        connection={connection}
                        busy={busy}
                        onSave={(draft) => saveEdit(connection.id, draft)}
                        onProbe={(draft) =>
                          probeConnection(connection.id, {
                            connectionId: connection.id,
                            baseUrl: draft.baseUrl,
                            apiKey: draft.clearKey ? "" : draft.apiKey,
                            timeoutMs: draft.timeoutMs,
                          })
                        }
                        onCancel={() => setEditingId("")}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {isCreateExpanded && (
            <div className="project-create">
              <h3>新增服务连接</h3>
              <div className="preset-row">
                <span className="preset-label">常用预设：</span>
                <div className="preset-chips">
                  {PROVIDER_PRESETS.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className={`preset-chip ${baseUrl.trim() === preset.baseUrl ? "active" : ""}`}
                      onClick={() => {
                        setName(preset.name);
                        setBaseUrl(preset.baseUrl);
                        setCreateProbe(null);
                      }}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-row">
                <label className="form-field">
                  <span>名称</span>
                  <input
                    value={name}
                    placeholder="例如：硅基流动"
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label className="form-field">
                  <span>API 地址</span>
                  <input
                    value={baseUrl}
                    type="url"
                    placeholder="https://api.example.com/v1"
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                </label>
              </div>
              <div className="form-row">
                <label className="form-field">
                  <span>API Key</span>
                  <input
                    type="password"
                    value={apiKey}
                    placeholder="本机服务如 Ollama 可留空"
                    autoComplete="new-password"
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </label>
                <label className="form-field">
                  <span>超时（秒）</span>
                  <select
                    className="select-input"
                    value={timeoutMs}
                    onChange={(event) =>
                      setTimeoutMs(Number(event.target.value))
                    }
                  >
                    {TIMEOUT_OPTIONS.map((value) => (
                      <option key={value} value={value * 1000}>
                        {value} 秒
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {createProbe && (
                <p
                  className={`probe-feedback ${createProbe.ok ? "ok" : "error"}`}
                >
                  {createProbe.message}
                </p>
              )}

              <div className="editor-actions">
                <button
                  className="btn primary"
                  disabled={busy || !name.trim() || !baseUrl.trim()}
                  onClick={() => void saveNew()}
                >
                  保存连接
                </button>
                <button
                  className="btn"
                  disabled={busy || !baseUrl.trim()}
                  onClick={() =>
                    void probeConnection("__create__", {
                      baseUrl: baseUrl.trim(),
                      apiKey: apiKey.trim(),
                      timeoutMs,
                    })
                  }
                >
                  测试连接
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
