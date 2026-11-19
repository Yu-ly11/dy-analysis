import { useState } from "react";
import { date, useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner, Loading } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { Connection } from "../../shared/types";
export function ConnectionForm() {
  const { refresh, notify } = useWorkbench();
  const { data, error, loading } = useResource<Connection>(
    "/api/settings/connection",
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [showToken, setShowToken] = useState(false);
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(`${label}已复制。`);
    } catch {
      setShowToken(true);
      notify("浏览器未允许复制，请在显示的输入框中选择并复制。");
    }
  }
  async function rotate() {
    if (
      !window.confirm(
        "更换配对凭证后，原来的插件需要重新填写凭证才能同步。确定更换？",
      )
    )
      return;
    setBusy(true);
    setActionError("");
    try {
      await api("/api/settings/connection/rotate", {
        method: "POST",
        body: "{}",
      });
      refresh();
      notify("配对凭证已更换，请更新插件设置。");
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const sources = data?.sources || [];
  return (
    <div className="settings-grid">
      <section className="settings-panel">
        <h2>连接浏览器插件</h2>
        <p className="panel-desc">
          使用原来的 DY 采集助手，将已有记录和后续采集自动同步到本机工作台。
        </p>
        <ErrorBanner error={error || actionError} />
        {loading && !data ? (
          <Loading />
        ) : data ? (
          <>
            <ol className="connection-steps">
              <li>
                <strong>重新加载原来的扩展</strong>
                <p>
                  在浏览器扩展管理页，重新加载已更新的 DY
                  采集助手。保留原来的扩展目录，以继续使用里面的历史数据。
                </p>
              </li>
              <li>
                <strong>点击一键连接本机工作台</strong>
                <p>
                  在插件设置页的“工作台同步”中点击“一键连接本机工作台”，会自动配对并开启同步；下方信息仅用于手动连接排错。
                </p>
              </li>
              <li>
                <strong>等待首次历史补传</strong>
                <p>
                  连接后，视频会自动出现在视频库；后续的补全和重采也会更新。
                </p>
              </li>
            </ol>
            <label className="form-field">
              <span>工作台地址</span>
              <div className="copy-field">
                <input readOnly value={data.baseUrl} aria-label="工作台地址" />
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copy(data.baseUrl, "工作台地址")}
                >
                  <Icon name="copy" />
                  复制
                </button>
              </div>
            </label>
            <label className="form-field">
              <span>配对凭证</span>
              <div className="copy-field">
                <input
                  readOnly
                  type={showToken ? "text" : "password"}
                  value={data.pairingToken}
                  aria-label="配对凭证"
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copy(data.pairingToken, "配对凭证")}
                >
                  <Icon name="copy" />
                  复制
                </button>
              </div>
              <p className="field-help">
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setShowToken((value) => !value)}
                >
                  {showToken ? "隐藏凭证" : "显示凭证"}
                </button>
              </p>
            </label>
            <div className="connection-example">
              <Icon name="plug" />
              <div>
                <strong>
                  {sources.length
                    ? `已收到 ${sources.length} 个采集端的数据`
                    : "等待插件连接"}
                </strong>
                <p>
                  {sources.length
                    ? "下方时间来自实际采集端通信记录。"
                    : "首次连接后会显示状态。"}
                </p>
              </div>
              <button className="btn small" onClick={refresh}>
                刷新
              </button>
            </div>
            {sources.map((source, index) => (
              <div
                className="sync-diagnostics"
                key={source.sourceId || source.id || index}
              >
                <div>
                  <span>{source.name || `采集端 ${index + 1}`}</span>
                  <span>{date(source.lastSeenAt || source.lastSeen)}</span>
                </div>
                {!!source.lastSyncAt && (
                  <div>
                    <span>最近同步</span>
                    <span>{date(source.lastSyncAt)}</span>
                  </div>
                )}
              </div>
            ))}
            <p className="field-help">
              待刷新媒体请求：{data.pendingMediaRequests ?? 0}{" "}
              条。清理插件数据不会删除已同步的工作台资料。
            </p>
            <div className="form-actions">
              <button
                className="btn"
                disabled={busy}
                onClick={() => void rotate()}
              >
                更换配对凭证
              </button>
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
