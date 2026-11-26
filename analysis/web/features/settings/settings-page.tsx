import { go } from "../../app/state";
import { BindingsPanel } from "./bindings-panel";
import { ConnectionsPanel } from "./connections-panel";
import { ConnectionForm } from "./plugin-connection";
import { ProfilesPanel } from "./profiles-panel";
import { RuntimeStatus } from "./runtime-status";
import { TemplatesPanel } from "./templates-panel";

export function Settings({ tab }: { tab: string }) {
  const activeTab = tab || "model";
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
              className={`status-tab ${activeTab === key ? "active" : ""}`}
              onClick={() => go(`settings/${key}`)}
            >
              {labels[key]}
            </button>
          ))}
        </div>
      </div>
      {activeTab === "connection" ? (
        <>
          <ConnectionForm />
          <RuntimeStatus />
        </>
      ) : activeTab === "templates" ? (
        <>
          <div className="settings-single-col">
            <TemplatesPanel />
          </div>
          <RuntimeStatus />
        </>
      ) : (
        <div className="settings-layout">
          <div className="settings-main-col">
            <ConnectionsPanel />
            <ProfilesPanel />
          </div>
          <div className="settings-side-col">
            <BindingsPanel />
            <RuntimeStatus />
          </div>
        </div>
      )}
    </>
  );
}
