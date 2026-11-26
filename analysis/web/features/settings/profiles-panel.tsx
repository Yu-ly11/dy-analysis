import { useEffect, useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type {
  ModelProfile,
  RoleBinding,
  ServiceConnection,
} from "../../shared/types";

export const CAPABILITIES = ["vision", "asr", "agent", "text"] as const;

export const capabilityLabel: Record<string, string> = {
  vision: "图文分析",
  asr: "语音识别",
  agent: "Agent对话",
  text: "文本生成",
};

const testButtonLabel: Record<string, string> = {
  vision: "测图文",
  asr: "测语音",
  agent: "测Agent",
  text: "测文本",
};

type ProfileFormProps = {
  connections: ServiceConnection[];
  initial?: ModelProfile;
  busy: boolean;
  submitLabel: string;
  onCancel?: () => void;
  onSubmit: (payload: {
    connectionId: string;
    name: string;
    model: string;
    capabilities: string[];
  }) => Promise<void>;
};

function ProfileForm({
  connections,
  initial,
  busy,
  submitLabel,
  onCancel,
  onSubmit,
}: ProfileFormProps) {
  const [connectionId, setConnectionId] = useState(
    initial?.connectionId || (connections.length === 1 ? connections[0].id : ""),
  );
  const [name, setName] = useState(initial?.name || "");
  const [model, setModel] = useState(initial?.model || "");
  const [capabilities, setCapabilities] = useState<string[]>(
    initial?.capabilities?.length ? initial.capabilities : ["vision"],
  );
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState("");
  const [modelFilter, setModelFilter] = useState("");

  useEffect(() => {
    if (!connectionId && connections.length === 1) {
      setConnectionId(connections[0].id);
    }
  }, [connectionId, connections]);

  async function pullModels() {
    if (!connectionId) return;
    setFetchingModels(true);
    setFetchError("");
    try {
      const result = await api<{ models: string[] }>(
        "/api/settings/connections/models",
        {
          method: "POST",
          body: JSON.stringify({ connectionId }),
        },
      );
      setFetchedModels(result.models || []);
      if (!result.models?.length) {
        setFetchError("连接成功，但接口未返回模型列表，请手动输入模型名称。");
      }
    } catch (err) {
      setFetchError(errorText(err));
    } finally {
      setFetchingModels(false);
    }
  }

  const filteredModels = fetchedModels
    .filter((id) =>
      modelFilter.trim()
        ? id.toLowerCase().includes(modelFilter.trim().toLowerCase())
        : true,
    )
    .slice(0, 60);

  const effectiveName = name.trim() || model.trim();

  return (
    <div className="profile-form-box">
      <div className="form-row">
        <label className="form-field">
          <span>服务连接</span>
          <select
            className="select-input"
            value={connectionId}
            onChange={(event) => {
              setConnectionId(event.target.value);
              setFetchedModels([]);
              setFetchError("");
            }}
          >
            <option value="">选择服务连接</option>
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span>配置别名（可选）</span>
          <input
            value={name}
            placeholder="留空默认使用模型名称"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </div>

      <div className="form-field">
        <div className="field-label-bar">
          <span>模型名称</span>
          <button
            type="button"
            className="text-button"
            disabled={!connectionId || fetchingModels}
            onClick={() => void pullModels()}
          >
            {fetchingModels ? "正在拉取……" : "从连接拉取模型列表"}
          </button>
        </div>
        <input
          value={model}
          placeholder="例如：Qwen/Qwen3.5-9B（可手动输入或从下方选择）"
          onChange={(event) => setModel(event.target.value)}
        />
        {fetchError && <p className="probe-feedback error">{fetchError}</p>}
        {fetchedModels.length > 0 && (
          <div className="model-picker-box">
            <div className="model-picker-head">
              <input
                className="patch-input"
                value={modelFilter}
                placeholder={`筛选可用模型（共 ${fetchedModels.length} 个）`}
                onChange={(event) => setModelFilter(event.target.value)}
              />
            </div>
            <div className="model-picker-chips">
              {filteredModels.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`preset-chip ${model.trim() === id ? "active" : ""}`}
                  onClick={() => setModel(id)}
                >
                  {id}
                </button>
              ))}
              {filteredModels.length === 0 && (
                <span className="field-help">没有匹配的模型，请直接手动输入</span>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="form-field">
        <span>用途能力</span>
        <div className="capability-checks">
          {CAPABILITIES.map((capability) => (
            <label key={capability} className="check-field">
              <input
                type="checkbox"
                checked={capabilities.includes(capability)}
                onChange={() =>
                  setCapabilities((previous) =>
                    previous.includes(capability)
                      ? previous.filter((item) => item !== capability)
                      : [...previous, capability],
                  )
                }
              />
              <span>{capabilityLabel[capability]}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="editor-actions">
        <button
          className="btn primary"
          disabled={
            busy ||
            !connectionId ||
            !model.trim() ||
            capabilities.length === 0
          }
          onClick={() =>
            void onSubmit({
              connectionId,
              name: effectiveName,
              model: model.trim(),
              capabilities,
            })
          }
        >
          {submitLabel}
        </button>
        {onCancel && (
          <button className="btn" disabled={busy} onClick={onCancel}>
            取消
          </button>
        )}
      </div>
    </div>
  );
}

export function ProfilesPanel() {
  const { refresh, notify } = useWorkbench();
  const connections = useResource<{ items: ServiceConnection[] }>(
    "/api/settings/connections",
  );
  const bindings = useResource<{ items: RoleBinding[] }>(
    "/api/settings/role-bindings",
  );
  const { data, error, loading } = useResource<{ items: ModelProfile[] }>(
    "/api/settings/model-profiles",
  );

  const connectionList = connections.data?.items || [];
  const profileList = data?.items || [];
  const bindingList = bindings.data?.items || [];

  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [feedback, setFeedback] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  const isCreateExpanded =
    showCreate || (!!data && profileList.length === 0 && connectionList.length > 0);

  async function autoBindEmptyRoles(profile: ModelProfile) {
    const autoRoles = (["vision", "agent", "text"] as const).filter((role) => {
      if (!profile.capabilities.includes(role)) return false;
      const existing = bindingList.find((item) => item.role === role);
      return !existing || (existing.kind === "api" && !existing.profileId);
    });
    if (autoRoles.length === 0) return [];
    const bound: string[] = [];
    for (const role of autoRoles) {
      try {
        await api(`/api/settings/role-bindings/${role}`, {
          method: "PUT",
          body: JSON.stringify({
            kind: "api",
            profileId: profile.id,
            config: {},
          }),
        });
        bound.push(capabilityLabel[role] || role);
      } catch {
        // 自动绑定失败不阻断保存主流程
      }
    }
    return bound;
  }

  async function createProfile(payload: {
    connectionId: string;
    name: string;
    model: string;
    capabilities: string[];
  }) {
    setBusy("save");
    setActionError("");
    try {
      const created = await api<ModelProfile>("/api/settings/model-profiles", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const autoBound = await autoBindEmptyRoles(created);
      setShowCreate(false);
      refresh();
      notify(
        autoBound.length > 0
          ? `模型配置已保存，并已自动绑定：${autoBound.join("、")}。`
          : "模型配置已保存。",
      );
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  async function updateProfile(
    id: string,
    payload: {
      connectionId: string;
      name: string;
      model: string;
      capabilities: string[];
    },
  ) {
    setBusy(`edit-${id}`);
    setActionError("");
    try {
      await api(`/api/settings/model-profiles/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      setEditingId("");
      setFeedback((prev) => {
        const next = { ...prev };
        for (const cap of CAPABILITIES) delete next[id + cap];
        return next;
      });
      refresh();
      notify("模型配置已更新。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  async function test(profile: ModelProfile, capability: string) {
    setBusy(`test-${profile.id}-${capability}`);
    setActionError("");
    setFeedback((previous) => ({
      ...previous,
      [profile.id + capability]: { ok: true, text: "正在实际调用接口测试……" },
    }));
    try {
      const result = await api<{
        ok?: boolean;
        elapsedMs?: number;
        model?: string;
        textPreview?: string;
      }>(
        `/api/settings/model-profiles/${encodeURIComponent(profile.id)}/test`,
        { method: "POST", body: JSON.stringify({ capability }) },
      );
      setFeedback((previous) => ({
        ...previous,
        [profile.id + capability]: {
          ok: result.ok !== false,
          text:
            result.ok === false
              ? "未通过"
              : `通过${result.elapsedMs != null ? `（${(result.elapsedMs / 1000).toFixed(1)}秒）` : ""}${result.textPreview ? ` · 示例：${result.textPreview}` : ""}`,
        },
      }));
      refresh();
    } catch (err) {
      setFeedback((previous) => ({
        ...previous,
        [profile.id + capability]: { ok: false, text: errorText(err) },
      }));
    } finally {
      setBusy("");
    }
  }

  async function remove(id: string) {
    if (!window.confirm("删除这个模型配置？绑定到它的用途会一起移除。")) return;
    setActionError("");
    try {
      await api(`/api/settings/model-profiles/${encodeURIComponent(id)}`, {
        method: "DELETE",
        body: "{}",
      });
      if (editingId === id) setEditingId("");
      refresh();
      notify("模型配置已删除。");
    } catch (err) {
      setActionError(errorText(err));
    }
  }

  return (
    <section className="settings-panel">
      <div className="settings-panel-head">
        <div>
          <h2>2. 模型配置</h2>
          <p className="panel-desc">
            能力测试通过只代表被测能力与模型可用，不代表所有视频都能成功；右侧“用途绑定”会优先推荐已测通的模型。
          </p>
        </div>
        {connectionList.length > 0 && profileList.length > 0 && (
          <button
            className="btn small"
            onClick={() => {
              setShowCreate((prev) => !prev);
              setActionError("");
            }}
          >
            {isCreateExpanded ? "收起表单" : "+ 新增模型"}
          </button>
        )}
      </div>

      <ErrorBanner error={error || actionError} />

      {loading && !data ? (
        <Loading />
      ) : (
        <>
          {connectionList.length === 0 ? (
            <div className="empty-hint-box">
              请先在上方新增并保存至少一个“服务连接”，再添加模型配置。
            </div>
          ) : profileList.length > 0 ? (
            <div className="connection-list">
              {profileList.map((profile) => {
                const conn = connectionList.find(
                  (item) => item.id === profile.connectionId,
                );
                const isEditing = editingId === profile.id;
                const displayCaps = profile.capabilities.length
                  ? profile.capabilities
                  : ["text"];
                const testedSet = new Set(profile.tested || []);

                return (
                  <div
                    key={profile.id}
                    className={`connection-item ${isEditing ? "editing" : ""}`}
                  >
                    <div className="connection-item-head">
                      <div className="connection-info">
                        <div className="connection-title-row">
                          <strong>{profile.name}</strong>
                          <span
                            className={`subtle-tag ${conn ? "" : "failed"}`}
                          >
                            {conn ? conn.name : "服务连接已缺失"}
                          </span>
                        </div>
                        <p className="field-help">{profile.model}</p>
                      </div>
                      <div className="connection-actions">
                        {displayCaps.map((cap) => (
                          <button
                            key={cap}
                            className="text-button"
                            disabled={busy.startsWith("test-") || !conn}
                            onClick={() => void test(profile, cap)}
                          >
                            {busy === `test-${profile.id}-${cap}`
                              ? "测试中…"
                              : testButtonLabel[cap] || `测${cap}`}
                          </button>
                        ))}
                        <button
                          className="text-button"
                          onClick={() => {
                            setEditingId(isEditing ? "" : profile.id);
                            setActionError("");
                          }}
                        >
                          {isEditing ? "收起" : "编辑"}
                        </button>
                        <button
                          className="text-button danger"
                          disabled={!!busy}
                          onClick={() => void remove(profile.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>

                    <div className="cap-badge-row">
                      {displayCaps.map((cap) => {
                        const isTested = testedSet.has(cap);
                        return (
                          <span
                            key={cap}
                            className={`subtle-tag ${isTested ? "done" : ""}`}
                          >
                            {isTested ? "✓ " : ""}
                            {capabilityLabel[cap] || cap}
                            {isTested ? "（已测通）" : "（未测）"}
                          </span>
                        );
                      })}
                    </div>

                    {CAPABILITIES.map((cap) => {
                      const item = feedback[profile.id + cap];
                      if (!item) return null;
                      return (
                        <p
                          key={cap}
                          className={`probe-feedback ${item.ok ? "ok" : "error"}`}
                        >
                          {capabilityLabel[cap]}测试：{item.text}
                        </p>
                      );
                    })}

                    {isEditing && (
                      <div className="inline-editor-box">
                        <ProfileForm
                          key={profile.id + ":" + profile.updatedAt}
                          connections={connectionList}
                          initial={profile}
                          busy={busy === `edit-${profile.id}`}
                          submitLabel="保存修改"
                          onCancel={() => setEditingId("")}
                          onSubmit={(payload) =>
                            updateProfile(profile.id, payload)
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}

          {isCreateExpanded && connectionList.length > 0 && (
            <div className="project-create">
              <h3>新增模型配置</h3>
              <ProfileForm
                connections={connectionList}
                busy={busy === "save"}
                submitLabel="保存模型配置"
                onCancel={
                  profileList.length > 0
                    ? () => setShowCreate(false)
                    : undefined
                }
                onSubmit={createProfile}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
