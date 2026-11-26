import { useEffect, useState } from "react";
import {
  date,
  duration,
  go,
  quantity,
  useResource,
  useWorkbench,
} from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Cover, ErrorBanner } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { ProjectDetail, Video } from "../../shared/types";

export function MaterialsPanel({ project }: { project: ProjectDetail }) {
  const { refresh, notify } = useWorkbench();
  const [addOpen, setAddOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [detailVideo, setDetailVideo] = useState<Video | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);

  const params = new URLSearchParams({
    limit: "60",
    ...(query ? { search: query } : {}),
  });
  const library = useResource<{ items: Video[]; total: number }>(
    addOpen ? `/api/videos?${params}` : null,
  );

  function togglePicked(id: string) {
    setPicked((previous) => {
      const next = new Set(previous);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async function add(ids = [...picked]) {
    if (!ids.length) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${encodeURIComponent(project.id)}/materials`, {
        method: "POST",
        body: JSON.stringify({ videoIds: ids }),
      });
      setPicked((previous) => {
        const next = new Set(previous);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      if (ids.length === picked.size) {
        setAddOpen(false);
        setSearch("");
      }
      setDetailVideo(null);
      refresh();
      notify(`已加入 ${ids.length} 条素材到项目。`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(videoId: string) {
    try {
      await api(
        `/api/projects/${encodeURIComponent(project.id)}/materials/${encodeURIComponent(videoId)}`,
        { method: "DELETE", body: "{}" },
      );
      refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const candidateItems = (library.data?.items || []).filter(
    (item) =>
      !item.isImage && !project.materials.some((m) => m.videoId === item.id),
  );

  const detailAlreadyInProject = detailVideo
    ? project.materials.some((m) => m.videoId === detailVideo.id)
    : false;
  const detailMediaUrl = detailVideo?.localMediaPath
    ? `/media/${detailVideo.localMediaPath}`
    : null;

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>素材</h2>
        <button
          type="button"
          className="btn small"
          onClick={() => setAddOpen((value) => !value)}
        >
          <Icon name={addOpen ? "close" : "library"} />
          {addOpen ? "收起选择" : "加入视频"}
        </button>
      </div>
      <ErrorBanner error={error} />
      {addOpen && (
        <div className="material-picker">
          <div className="material-picker-head">
            <input
              className="material-search-input"
              value={search}
              placeholder="搜索视频标题或作者…"
              onChange={(event) => setSearch(event.target.value)}
            />
            <span className="field-help">
              {library.data
                ? `显示 ${candidateItems.length} 条可选（共 ${library.data.total} 条），点击卡片可查看详情`
                : "加载中…"}
            </span>
          </div>
          <div className="material-options">
            {candidateItems.map((item) => {
              const isChecked = picked.has(item.id);
              const analyzed = Boolean(
                item.latestAnalysisId || item.latestFullAnalysisId,
              );
              return (
                <div
                  key={item.id}
                  className={`material-option ${isChecked ? "selected" : ""}`}
                >
                  <label
                    className="material-option-check"
                    title="勾选此视频"
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => togglePicked(item.id)}
                    />
                  </label>
                  <button
                    type="button"
                    className="material-option-body"
                    onClick={() => setDetailVideo(item)}
                    title="点击查看视频详细信息"
                  >
                    <Cover url={item.coverUrl} alt={item.title} />
                    <div className="material-option-info">
                      <span>{item.title}</span>
                      <small>
                        {item.authorName || "本地视频"}
                        {item.durationMs
                          ? ` · ${duration(item.durationMs)}`
                          : ""}
                        {analyzed ? " · 已分析" : ""}
                      </small>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
          {!library.loading && candidateItems.length === 0 && (
            <p className="field-help">没有匹配的未加入视频。</p>
          )}
          <div className="form-actions">
            <button
              type="button"
              className="btn"
              onClick={() => setAddOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !picked.size}
              onClick={() => void add()}
            >
              加入 {picked.size || ""}
            </button>
          </div>
        </div>
      )}
      {project.materials.length ? (
        project.materials.map((material) => {
          const v = material.video;
          const hasHook = Boolean(v?.latestAnalysisId);
          const hasFull = Boolean(v?.latestFullAnalysisId);
          return (
            <div key={material.videoId} className="material-row">
              {v ? (
                <button
                  type="button"
                  className="material-row-trigger"
                  onClick={() => setDetailVideo(v)}
                  title="点击查看视频详细信息"
                >
                  <Cover url={v.coverUrl} alt={v.title} />
                  <div>
                    <p>
                      <strong>{v.title}</strong>
                    </p>
                    <div className="material-meta-line">
                      <span className="field-help">
                        {v.authorName || "本地视频"} · {date(material.addedAt)}
                      </span>
                      {hasHook && (
                        <span className="subtle-tag done">已分析开头</span>
                      )}
                      {hasFull && (
                        <span className="subtle-tag done">已分析全片</span>
                      )}
                      {!hasHook && !hasFull && (
                        <span className="subtle-tag">待分析</span>
                      )}
                    </div>
                  </div>
                </button>
              ) : (
                <>
                  <Cover url="" alt={material.videoId} />
                  <div>
                    <p>
                      <strong>{material.videoId}</strong>
                    </p>
                    <div className="material-meta-line">
                      <span className="field-help">
                        本地视频 · {date(material.addedAt)}
                      </span>
                    </div>
                  </div>
                </>
              )}
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  go(`transcript/${encodeURIComponent(material.videoId)}`)
                }
              >
                文案
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  go(`full/${encodeURIComponent(material.videoId)}`)
                }
              >
                全片
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  go(`detail/${encodeURIComponent(material.videoId)}`)
                }
              >
                开头
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => void remove(material.videoId)}
              >
                移出
              </button>
            </div>
          );
        })
      ) : (
        <p className="field-help">
          还没有素材。加入视频后，Agent 与比较报告都会引用它们的资料版本。
        </p>
      )}

      {/* 视频详细信息弹窗 */}
      {detailVideo && (
        <dialog
          className="dialog material-detail-dialog"
          open
          onCancel={() => setDetailVideo(null)}
        >
          <div className="dialog-head">
            <h2>视频详情</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => setDetailVideo(null)}
              aria-label="关闭视频详情"
            >
              <Icon name="close" />
            </button>
          </div>

          <div className="preview-player">
            {detailMediaUrl ? (
              <video
                controls
                preload="metadata"
                poster={detailVideo.coverUrl}
                src={detailMediaUrl}
              />
            ) : (
              <Cover url={detailVideo.coverUrl} alt={detailVideo.title} />
            )}
          </div>

          <h3 className="material-detail-title">{detailVideo.title}</h3>

          <div className="material-detail-meta">
            <span>作者：{detailVideo.authorName || "作者未知"}</span>
            <span>时长：{duration(detailVideo.durationMs)}</span>
            <span>采集于：{date(detailVideo.collectedAt)}</span>
            {detailVideo.keyword && (
              <span className="subtle-tag">关键词：{detailVideo.keyword}</span>
            )}
          </div>

          <div className="material-detail-stats">
            <span className="material-stat-pill">
              <Icon name="heart" />
              赞 {quantity(detailVideo.likes)}
            </span>
            <span className="material-stat-pill">
              <Icon name="comment" />
              评 {quantity(detailVideo.comments)}
            </span>
            <span className="material-stat-pill">
              <Icon name="bookmark" />
              藏 {quantity(detailVideo.saves)}
            </span>
            <span className="material-stat-pill">
              <Icon name="send" />
              转 {quantity(detailVideo.shares)}
            </span>
          </div>

          <div className="material-detail-status">
            {detailVideo.latestAnalysisId ? (
              <button
                type="button"
                className="subtle-tag done"
                onClick={() => {
                  setDetailVideo(null);
                  go(`detail/${encodeURIComponent(detailVideo.id)}`);
                }}
              >
                已分析开头（点击查看）
              </button>
            ) : (
              <span className="subtle-tag">未分析开头</span>
            )}
            {detailVideo.latestFullAnalysisId ? (
              <button
                type="button"
                className="subtle-tag done"
                onClick={() => {
                  setDetailVideo(null);
                  go(`full/${encodeURIComponent(detailVideo.id)}`);
                }}
              >
                已分析全片（点击查看）
              </button>
            ) : (
              <span className="subtle-tag">未分析全片</span>
            )}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setDetailVideo(null);
                go(`transcript/${encodeURIComponent(detailVideo.id)}`);
              }}
            >
              查看文案
            </button>
          </div>

          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              onClick={() => setDetailVideo(null)}
            >
              关闭
            </button>
            {!detailAlreadyInProject && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    togglePicked(detailVideo.id);
                    setDetailVideo(null);
                  }}
                >
                  {picked.has(detailVideo.id) ? "取消勾选" : "勾选待加入"}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void add([detailVideo.id])}
                >
                  {busy ? "加入中…" : "直接加入项目"}
                </button>
              </>
            )}
          </div>
        </dialog>
      )}
    </div>
  );
}
