import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { date, go, useWorkbench } from "../app/state";
import { api, errorText } from "./api";
import { Icon } from "./icons";
import type { Video } from "./types";

export function ErrorBanner({
  error,
  children,
}: {
  error?: string;
  children?: ReactNode;
}) {
  return error ? (
    <div className="error-banner" role="alert">
      <Icon name="error" />
      <div>
        <p>{error}</p>
        {children}
      </div>
    </div>
  ) : null;
}
export function Empty({
  title,
  children,
  icon = "library",
}: {
  title: string;
  children?: ReactNode;
  icon?: string;
}) {
  return (
    <div className="empty">
      <Icon name={icon} />
      <h2>{title}</h2>
      <div className="empty-content">{children}</div>
    </div>
  );
}
export function Loading({ text = "正在读取本机数据……" }: { text?: string }) {
  return (
    <div className="loading-state" role="status">
      <span className="spinning">
        <Icon name="refresh" />
      </span>
      {text}
    </div>
  );
}
export function Cover({
  url,
  alt,
  className = "",
}: {
  url?: string;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  return url && !failed ? (
    <img
      className={className}
      src={url}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  ) : (
    <div
      className={`cover-fallback ${className}`}
      aria-label={`${alt}，暂时没有封面`}
    >
      <Icon name="play" />
      <span>暂无封面</span>
    </div>
  );
}
export function Shell({
  children,
  active,
}: {
  children: ReactNode;
  active: string;
}) {
  const { dashboard, dashboardError, streamReady, refresh } = useWorkbench();
  const pending =
    (dashboard?.counts?.running || 0) + (dashboard?.counts?.queued || 0);
  return (
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        跳到内容
      </a>
      <div className="shell">
        <aside className="sidebar" aria-label="主导航">
          <a className="brand" href="#library" aria-label="抖音分析助手首页">
            <span className="brand-mark">
              <i />
              <i />
              <i />
            </span>
            <span>
              <strong>抖音分析</strong>
              <small>视频研究工作台</small>
            </span>
          </a>
          <nav className="nav">
            <button
              className={active === "library" ? "active" : ""}
              aria-current={active === "library" ? "page" : undefined}
              onClick={() => go("library")}
            >
              <Icon name="library" />
              <span>视频库</span>
            </button>
            <button
              className={active === "tasks" ? "active" : ""}
              aria-current={active === "tasks" ? "page" : undefined}
              onClick={() => go("tasks")}
            >
              <Icon name="tasks" />
              <span>分析任务</span>
              {pending > 0 && <b className="nav-count">{pending}</b>}
            </button>
            <button
              className={active === "projects" ? "active" : ""}
              aria-current={active === "projects" ? "page" : undefined}
              onClick={() => go("projects")}
            >
              <Icon name="agent" />
              <span>研究项目</span>
            </button>
            <button
              className={active === "evaluation" ? "active" : ""}
              aria-current={active === "evaluation" ? "page" : undefined}
              onClick={() => go("evaluation")}
            >
              <Icon name="eval" />
              <span>内部评测</span>
            </button>
            <div className="nav-divider" />
            <button
              className={active === "settings" ? "active" : ""}
              aria-current={active === "settings" ? "page" : undefined}
              onClick={() => go("settings/model")}
            >
              <Icon name="settings" />
              <span>设置</span>
            </button>
          </nav>
          <div className="sidebar-bottom">
            <div className="local-line">
              <span
                className={`local-dot ${dashboardError ? "offline" : ""}`}
              />
              {dashboardError ? "服务暂不可用" : "本机工作台"}
            </div>
            <p className="sidebar-note">素材与分析结果保存在本机。</p>
          </div>
        </aside>
        <header className="topbar">
          <div className="workspace-name">
            <Icon name="folder" />
            个人工作台
          </div>
          <div className="topbar-right">
            <span
              className={`service-status ${streamReady ? "" : "disconnected"}`}
            >
              <span className="local-dot" />
              {streamReady ? "实时更新已连接" : "正在连接实时更新"}
            </span>
            <span className="avatar" aria-label="个人空间">
              我
            </span>
          </div>
        </header>
        <main id="main" className="content" tabIndex={-1}>
          {dashboardError && (
            <ErrorBanner error={`无法连接本机服务：${dashboardError}`}>
              <button className="text-button" onClick={refresh}>
                重新连接
              </button>
            </ErrorBanner>
          )}
          {!streamReady && !dashboardError && (
            <p className="connection-note">
              实时通道正在重连，当前数据仍可查看；恢复后会自动补查。
            </p>
          )}
          {children}
        </main>
      </div>
    </>
  );
}
export function ImportActions({
  onDone,
}: {
  onDone?: (video?: Video) => void;
}) {
  const { refresh, notify } = useWorkbench();
  const jsonRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function importJSON(file: File) {
    setBusy("正在导入数据");
    setError("");
    try {
      if (file.size > 20 * 1024 * 1024)
        throw new Error("JSON 文件超过 20MB，请分批导出再导入。");
      const content: unknown = JSON.parse(await file.text());
      const result = await api<{ updated?: number; imported?: number }>(
        "/api/import",
        { method: "POST", body: JSON.stringify(content) },
      );
      notify(
        `导入完成${typeof result.updated === "number" ? `，更新 ${result.updated} 条记录` : ""}。`,
      );
      refresh();
      onDone?.();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy("");
      if (jsonRef.current) jsonRef.current.value = "";
    }
  }
  async function uploadVideo(file: File) {
    setBusy("正在上传视频");
    setError("");
    try {
      if (file.size > 512 * 1024 * 1024)
        throw new Error("视频超过 512MB，请先压缩后再上传。");
      const result = await api<{ video: Video }>("/api/videos/upload", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
        },
        body: file,
      });
      notify("本地视频已加入视频库，可以选择分析。");
      refresh();
      onDone?.(result.video);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy("");
      if (videoRef.current) videoRef.current.value = "";
    }
  }
  return (
    <div className="import-actions">
      <input
        ref={jsonRef}
        className="visually-hidden"
        type="file"
        accept=".json,application/json"
        aria-label="选择插件 JSON 文件"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void importJSON(file);
        }}
      />
      <input
        ref={videoRef}
        className="visually-hidden"
        type="file"
        accept="video/*,.mp4,.mov,.mkv,.webm"
        aria-label="选择本地视频文件"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void uploadVideo(file);
        }}
      />
      <button
        className="btn"
        disabled={!!busy}
        onClick={() => jsonRef.current?.click()}
      >
        <Icon name="folder" />
        导入插件 JSON
      </button>
      <button
        className="btn"
        disabled={!!busy}
        onClick={() => videoRef.current?.click()}
      >
        <Icon name="upload" />
        上传本地视频
      </button>
      {busy && (
        <span className="field-help" role="status">
          {busy}，请稍候……
        </span>
      )}
      {error && (
        <span className="inline-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
export function Preview({
  video,
  onClose,
  onAnalyze,
  onRemix,
}: {
  video: Video;
  onClose: () => void;
  onAnalyze: (video: Video) => void;
  onRemix?: (video: Video) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    return () => dialog.current?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) {
          const rect = dialog.current.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            onClose();
        }
      }}
    >
      <div className="dialog-head">
        <h2>采集素材</h2>
        <button className="icon-button" onClick={onClose} aria-label="关闭预览">
          <Icon name="close" />
        </button>
      </div>
      <div className="preview-player">
        <Cover url={video.coverUrl} alt={video.title} />
      </div>
      <p>{video.title}</p>
      <p className="preview-note">
        {video.isImage
          ? "这是图集，第一版暂不分析图集。"
          : "选择分析后才获取视频文件。已有分析可直接查看对应素材。"}
      </p>
      <p className="field-help">
        {video.authorName || "作者未知"} · 采集于 {date(video.collectedAt)}
      </p>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose}>
          关闭
        </button>
        {!video.isImage && onRemix && (
          <button
            className="btn"
            onClick={() => {
              onClose();
              onRemix(video);
            }}
            title="基于该视频提取黄金钩子与节奏，仿写分镜脚本"
          >
            <Icon name="spark" />
            仿写分镜
          </button>
        )}
        {video.latestAnalysisId || video.latestFullAnalysisId || video.status === "completed" ? (
          <>
            {!video.isImage && (
              <button
                className="btn"
                disabled={["running", "queued"].includes(video.status)}
                onClick={() => {
                  onClose();
                  onAnalyze(video);
                }}
                title="重新分析开头"
              >
                重新分析
              </button>
            )}
            <button
              className="btn primary"
              onClick={() => {
                onClose();
                const targetRoute =
                  video.latestFullAnalysisId && !video.latestAnalysisId
                    ? `full/${encodeURIComponent(video.id)}`
                    : `detail/${encodeURIComponent(video.id)}`;
                go(targetRoute);
              }}
            >
              查看分析结果
            </button>
          </>
        ) : (
          !video.isImage && (
            <button
              className="btn primary"
              disabled={["running", "queued"].includes(video.status)}
              onClick={() => {
                onClose();
                onAnalyze(video);
              }}
            >
              <Icon name="spark" />
              分析开头
            </button>
          )
        )}
      </div>
    </dialog>
  );
}
