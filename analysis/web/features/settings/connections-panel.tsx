import { useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type { ServiceConnection } from "../../shared/types";
export function ConnectionsPanel() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<{ items: ServiceConnection[] }>(
    "/api/settings/connections",
  );
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(90000);
  const [editingId, setEditingId] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  async function save() {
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
      refresh();
      notify("服务连接已保存。");
    } catch (err) {
      setActionError(errorText(err));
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
    try {
      await api(`/api/settings/connections/${encodeURIComponent(id)}`, {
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
      <h2>服务连接</h2>
      <p className="panel-desc">
        同一连接可被多个模型配置引用；密钥按连接保存，接口不回填。
      </p>
      <ErrorBanner error={error || actionError} />
      {loading && !data ? (
        <Loading />
      ) : (
        <>
          <div className="connection-list">
            {data?.items.map((connection) => (
              <div
                key={connection.id}
                className={`connection-item ${editingId === connection.id ? "editing" : ""}`}
              >
                <div>
                  <strong>{connection.name}</strong>
                  <p className="field-help">
                    {connection.baseUrl} · 超时{connection.timeoutMs / 1000}秒 ·{" "}
                    {connection.hasKey ? "已保存密钥" : "无密钥"}
                  </p>
                </div>
                <div className="connection-actions">
                  <button
                    className="text-button"
                    onClick={() => {
                      setEditingId(
                        editingId === connection.id ? "" : connection.id,
                      );
                      setName(connection.name);
                      setBaseUrl(connection.baseUrl);
                      setTimeoutMs(connection.timeoutMs);
                      setApiKey("");
                    }}
                  >
                    {editingId === connection.id ? "收起" : "编辑"}
                  </button>
                  <button
                    className="text-button"
                    onClick={() => void remove(connection.id)}
                  >
                    删除
                  </button>
                </div>
                {editingId === connection.id && (
                  <div className="edit-inline">
                    <input
                      className="patch-input"
                      value={name}
                      placeholder="名称"
                      onChange={(event) => setName(event.target.value)}
                    />
                    <input
                      className="patch-input"
                      value={baseUrl}
                      placeholder="https://api.example.com/v1"
                      onChange={(event) => setBaseUrl(event.target.value)}
                    />
                    <input
                      className="patch-input"
                      type="password"
                      value={apiKey}
                      placeholder="新密钥（留空保留原密钥）"
                      autoComplete="new-password"
                      onChange={(event) => setApiKey(event.target.value)}
                    />
                    <button
                      className="btn small primary"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await api(
                            `/api/settings/connections/${encodeURIComponent(connection.id)}`,
                            {
                              method: "PUT",
                              body: JSON.stringify({
                                name: name.trim(),
                                baseUrl: baseUrl.trim(),
                                apiKey: apiKey,
                                timeoutMs,
                              }),
                            },
                          );
                          setEditingId("");
                          refresh();
                          notify("服务连接已更新。");
                        } catch (err) {
                          setActionError(errorText(err));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      保存
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="project-create">
            <h3>新增服务连接</h3>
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
                  {[30, 60, 90, 120, 180, 300].map((value) => (
                    <option key={value} value={value * 1000}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button
              className="btn primary"
              disabled={busy || !name.trim() || !baseUrl.trim()}
              onClick={() => void save()}
            >
              保存连接
            </button>
          </div>
        </>
      )}
    </section>
  );
}
