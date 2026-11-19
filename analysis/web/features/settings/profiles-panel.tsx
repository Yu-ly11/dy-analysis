import { useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type { ModelProfile, ServiceConnection } from "../../shared/types";
export const CAPABILITIES = ["vision", "asr", "agent", "text"] as const;

export const capabilityLabel = {
  vision: "图文分析",
  asr: "语音识别",
  agent: "Agent对话",
  text: "文本生成",
} as Record<string, string>;

export function ProfilesPanel() {
  const { refresh, notify } = useWorkbench();
  const connections = useResource<{ items: ServiceConnection[] }>(
    "/api/settings/connections",
  );
  const { data, error, loading } = useResource<{ items: ModelProfile[] }>(
    "/api/settings/model-profiles",
  );
  const [connectionId, setConnectionId] = useState("");
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const [capabilities, setCapabilities] = useState<string[]>(["vision"]);
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  async function save() {
    setBusy("save");
    setActionError("");
    try {
      await api("/api/settings/model-profiles", {
        method: "POST",
        body: JSON.stringify({
          connectionId,
          name: name.trim(),
          model: model.trim(),
          capabilities,
        }),
      });
      setName("");
      setModel("");
      refresh();
      notify("模型配置已保存。");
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
      [profile.id + capability]: "正在实际调用接口测试……",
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
        [profile.id + capability]:
          result.ok === false
            ? "未通过"
            : `通过${result.elapsedMs != null ? `，${(result.elapsedMs / 1000).toFixed(1)}秒` : ""}${result.textPreview ? `，识别示例：${result.textPreview}` : ""}`,
      }));
      refresh();
    } catch (err) {
      setFeedback((previous) => ({
        ...previous,
        [profile.id + capability]: "",
      }));
      setActionError(errorText(err));
    } finally {
      setBusy("");
    }
  }
  async function remove(id: string) {
    if (!window.confirm("删除这个模型配置？绑定到它的用途会一起移除。")) return;
    try {
      await api(`/api/settings/model-profiles/${encodeURIComponent(id)}`, {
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
      <h2>模型配置</h2>
      <p className="panel-desc">
        能力测试通过只代表被测能力与模型，不宣称所有视频都能成功。
      </p>
      <ErrorBanner error={error || actionError} />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="connection-list">
          {data?.items.map((profile) => (
            <div key={profile.id} className="connection-item">
              <div>
                <strong>{profile.name}</strong>
                <p className="field-help">
                  {profile.model} ·{" "}
                  {profile.capabilities
                    .map((c) => capabilityLabel[c] || c)
                    .join("、") || "文本"}
                </p>
                {feedback[profile.id + "vision"] && (
                  <p className="field-help">
                    vision 测试：{feedback[profile.id + "vision"]}
                  </p>
                )}
                {feedback[profile.id + "asr"] && (
                  <p className="field-help">
                    asr 测试：{feedback[profile.id + "asr"]}
                  </p>
                )}
                {feedback[profile.id + "agent"] && (
                  <p className="field-help">
                    agent 测试：{feedback[profile.id + "agent"]}
                  </p>
                )}
              </div>
              <div className="connection-actions">
                <button
                  className="text-button"
                  disabled={busy.startsWith("test-")}
                  onClick={() => void test(profile, "vision")}
                >
                  测图文
                </button>
                <button
                  className="text-button"
                  disabled={busy.startsWith("test-")}
                  onClick={() => void test(profile, "asr")}
                >
                  测语音
                </button>
                <button
                  className="text-button"
                  disabled={busy.startsWith("test-")}
                  onClick={() => void test(profile, "agent")}
                >
                  测Agent
                </button>
                <button
                  className="text-button"
                  onClick={() => void remove(profile.id)}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="project-create">
        <h3>新增模型配置</h3>
        <div className="form-row">
          <label className="form-field">
            <span>服务连接</span>
            <select
              className="select-input"
              value={connectionId}
              onChange={(event) => setConnectionId(event.target.value)}
            >
              <option value="">选择连接</option>
              {connections.data?.items.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.name}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span>名称</span>
            <input
              value={name}
              placeholder="例如：图文分析"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>模型名称</span>
            <input
              value={model}
              placeholder="Qwen/Qwen3.5-9B"
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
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
        <button
          className="btn primary"
          disabled={!!busy || !connectionId || !name.trim() || !model.trim()}
          onClick={() => void save()}
        >
          保存模型配置
        </button>
      </div>
    </section>
  );
}
