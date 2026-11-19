import { useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type { ModelProfile, RoleBinding } from "../../shared/types";
export const ROLES = ["asr", "vision", "agent", "text"] as const;

export const roleLabel = {
  asr: "语音识别",
  vision: "视频图文分析",
  agent: "Agent对话与脚本",
  text: "文本生成",
} as Record<string, string>;

export function BindingsPanel() {
  const { refresh, notify } = useWorkbench();
  const profiles = useResource<{ items: ModelProfile[] }>(
    "/api/settings/model-profiles",
  );
  const { data, error, loading } = useResource<{ items: RoleBinding[] }>(
    "/api/settings/role-bindings",
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const bindings = data?.items || [];
  async function save(role: string, kind: "local" | "api", profileId: string) {
    setBusy(true);
    setActionError("");
    try {
      await api(`/api/settings/role-bindings/${role}`, {
        method: "PUT",
        body: JSON.stringify({
          kind,
          profileId: profileId || null,
          config: {},
        }),
      });
      refresh();
      notify("用途绑定已更新。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-panel">
      <h2>用途绑定</h2>
      <p className="panel-desc">
        语音识别支持本地（Whisper small）或
        API；任务可覆盖默认方式，失败不悄悄更换供应商。密钥更换只影响后续调用，历史任务快照不变。
      </p>
      <ErrorBanner error={error || actionError} />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="binding-list">
          {ROLES.map((role) => {
            const binding = bindings.find((item) => item.role === role);
            return (
              <div key={role} className="binding-row">
                <strong>{roleLabel[role]}</strong>
                <select
                  className="select-input"
                  value={binding?.kind || (role === "asr" ? "local" : "api")}
                  onChange={(event) =>
                    void save(
                      role,
                      event.target.value as any,
                      binding?.profileId || "",
                    )
                  }
                >
                  <option value="local">本机引擎</option>
                  <option value="api">API 模型</option>
                </select>
                {(binding?.kind || (role === "asr" ? "local" : "api")) ===
                  "api" && (
                  <select
                    className="select-input"
                    value={binding?.profileId || ""}
                    onChange={(event) =>
                      void save(role, "api", event.target.value)
                    }
                  >
                    <option value="">选择模型配置</option>
                    {profiles.data?.items.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name} · {profile.model}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
