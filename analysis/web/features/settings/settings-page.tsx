import { go } from "../../app/state";
import { BindingsPanel } from "./bindings-panel";
import { ConnectionsPanel } from "./connections-panel";
import { ConnectionForm } from "./plugin-connection";
import { ProfilesPanel } from "./profiles-panel";
import { RuntimeStatus } from "./runtime-status";
import { TemplatesPanel } from "./templates-panel";
export function Settings({ tab }: { tab: string }) {
  const labels: Record<string, string> = {
    model: "模型配置",
    connection: "插件连接",
    templates: "提示词模板",
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>设置</h1>
          <p className="page-description">
            连接采集插件，配置服务、模型与用途绑定，维护个人提示词模板。
          </p>
        </div>
      </div>
      <div className="toolbar settings-tabs">
        <div className="status-tabs">
          {["model", "connection", "templates"].map((key) => (
            <button
              key={key}
              className={`status-tab ${(tab || "model") === key ? "active" : ""}`}
              onClick={() => go(`settings/${key}`)}
            >
              {labels[key]}
            </button>
          ))}
        </div>
      </div>
      {tab === "connection" ? (
        <ConnectionForm />
      ) : tab === "templates" ? (
        <div className="settings-grid">
          <TemplatesPanel />
        </div>
      ) : (
        <div className="settings-grid">
          <ConnectionsPanel />
          <ProfilesPanel />
          <BindingsPanel />
        </div>
      )}
      <RuntimeStatus />
    </>
  );
}
