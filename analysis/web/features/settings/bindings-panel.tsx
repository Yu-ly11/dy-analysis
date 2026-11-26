import { useState } from "react";
import { useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import type {
  ModelProfile,
  RoleBinding,
  ServiceConnection,
} from "../../shared/types";

export const ROLES = ["asr", "vision", "agent", "text"] as const;

export const roleLabel: Record<string, string> = {
  asr: "语音识别",
  vision: "视频图文分析",
  agent: "Agent对话与脚本",
  text: "文本生成",
};

const roleDescription: Record<string, string> = {
  asr: "支持本机 Whisper small 或 API 转写模型",
  vision: "用于分析视频关键帧与内容结构",
  agent: "用于项目对话、工具调用与分镜生成",
  text: "用于纯文本总结、改写与跨视频对比",
};

export function BindingsPanel() {
  const { refresh, notify } = useWorkbench();
  const connections = useResource<{ items: ServiceConnection[] }>(
    "/api/settings/connections",
  );
  const profiles = useResource<{ items: ModelProfile[] }>(
    "/api/settings/model-profiles",
  );
  const { data, error, loading } = useResource<{ items: RoleBinding[] }>(
    "/api/settings/role-bindings",
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const bindings = data?.items || [];
  const profileItems = profiles.data?.items || [];
  const connectionItems = connections.data?.items || [];

  const connectionName = (id: string) =>
    connectionItems.find((item) => item.id === id)?.name || "";

  async function save(role: string, kind: "local" | "api", profileId: string) {
    setBusy(true);
    setActionError("");
    try {
      if (kind === "api" && !profileId) {
        await api(`/api/settings/role-bindings/${role}`, {
          method: "DELETE",
          body: "{}",
        });
      } else {
        await api(`/api/settings/role-bindings/${role}`, {
          method: "PUT",
          body: JSON.stringify({
            kind,
            profileId: kind === "api" ? profileId || null : null,
            config: {},
          }),
        });
      }
      refresh();
      notify("用途绑定已更新。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function formatOptionLabel(profile: ModelProfile, role: string) {
    const conn = connectionName(profile.connectionId);
    const tested = (profile.tested || []).includes(role);
    const prefix = tested ? "✓ " : "";
    const suffix = conn ? `（${conn}）` : "";
    return `${prefix}${profile.name} · ${profile.model}${suffix}`;
  }

  return (
    <section className="settings-panel">
      <h2>3. 用途绑定</h2>
      <p className="panel-desc">
        为各类分析与创作任务指定默认模型；任务失败不会悄悄更换供应商，更换密钥只影响后续调用。
      </p>
      <ErrorBanner error={error || actionError} />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="binding-list">
          {ROLES.map((role) => {
            const binding = bindings.find((item) => item.role === role);
            const supportsLocal = role === "asr";
            const currentKind: "local" | "api" = supportsLocal
              ? binding?.kind || "local"
              : "api";
            const invalidLocal = !supportsLocal && binding?.kind === "local";
            const selectedProfile =
              currentKind === "api" && binding?.profileId
                ? profileItems.find((item) => item.id === binding.profileId)
                : undefined;

            const matchingProfiles = profileItems.filter((item) =>
              (item.capabilities || []).includes(role),
            );
            const otherProfiles = profileItems.filter(
              (item) => !(item.capabilities || []).includes(role),
            );
            const sortedMatching = [...matchingProfiles].sort((a, b) => {
              const aTested = (a.tested || []).includes(role) ? 0 : 1;
              const bTested = (b.tested || []).includes(role) ? 0 : 1;
              return aTested - bTested;
            });

            const needsCapabilityTest =
              selectedProfile &&
              !(selectedProfile.tested || []).includes(role);

            return (
              <div key={role} className="binding-card">
                <div className="binding-head">
                  <div>
                    <strong>{roleLabel[role]}</strong>
                    <p className="field-help">{roleDescription[role]}</p>
                  </div>
                  {currentKind === "local" ? (
                    <span className="subtle-tag done">本机引擎</span>
                  ) : selectedProfile ? (
                    <span
                      className={`subtle-tag ${needsCapabilityTest ? "" : "done"}`}
                    >
                      {needsCapabilityTest ? "已绑定（未测）" : "✓ 已测通"}
                    </span>
                  ) : (
                    <span className="subtle-tag failed">未配置</span>
                  )}
                </div>

                <div className="binding-controls">
                  {supportsLocal && (
                    <select
                      className="select-input"
                      disabled={busy}
                      value={currentKind}
                      onChange={(event) => {
                        const nextKind = event.target.value as "local" | "api";
                        if (nextKind === "local") {
                          void save(role, "local", "");
                        } else {
                          const fallback =
                            sortedMatching[0]?.id || profileItems[0]?.id || "";
                          if (fallback) {
                            void save(role, "api", fallback);
                          } else {
                            setActionError(
                              "请先在左侧添加支持语音识别的 API 模型配置。",
                            );
                          }
                        }
                      }}
                    >
                      <option value="local">本机引擎（Whisper）</option>
                      <option value="api">API 模型</option>
                    </select>
                  )}

                  {currentKind === "api" && (
                    <select
                      className="select-input binding-model-select"
                      disabled={busy}
                      value={selectedProfile?.id || ""}
                      onChange={(event) =>
                        void save(role, "api", event.target.value)
                      }
                    >
                      <option value="">
                        {profileItems.length
                          ? "请选择模型配置…"
                          : "暂无模型配置，请先在左侧添加"}
                      </option>
                      {sortedMatching.length > 0 && (
                        <optgroup label="匹配此能力的模型">
                          {sortedMatching.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              {formatOptionLabel(profile, role)}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {otherProfiles.length > 0 && (
                        <optgroup label="其他模型（未声明此能力）">
                          {otherProfiles.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              {formatOptionLabel(profile, role)}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  )}
                </div>

                {invalidLocal && (
                  <p className="probe-feedback error">
                    当前记录为“本机引擎”，但此用途仅支持 API 模型，请重新选择模型。
                  </p>
                )}
                {needsCapabilityTest && (
                  <p className="binding-hint">
                    提示：当前模型尚未通过“{roleLabel[role]}”测试，建议先在左侧测试确认可用。
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
