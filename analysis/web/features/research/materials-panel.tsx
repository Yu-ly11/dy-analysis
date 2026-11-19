import { useState } from "react";
import { date, go, useResource, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Cover, ErrorBanner } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { ProjectDetail, Video } from "../../shared/types";
export function MaterialsPanel({ project }: { project: ProjectDetail }) {
  const { refresh, notify } = useWorkbench();
  const library = useResource<{ items: Video[]; total: number }>(
    "/api/videos?limit=100",
  );
  const [addOpen, setAddOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function add() {
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${encodeURIComponent(project.id)}/materials`, {
        method: "POST",
        body: JSON.stringify({ videoIds: [...picked] }),
      });
      setPicked(new Set());
      setAddOpen(false);
      refresh();
      notify("素材已加入项目。");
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
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>素材</h2>
        <button
          className="btn small"
          onClick={() => setAddOpen((value) => !value)}
        >
          <Icon name="library" />
          加入视频
        </button>
      </div>
      <ErrorBanner error={error} />
      {addOpen && (
        <div className="material-picker">
          <p className="field-help">
            从视频库选择素材（同一视频可属于多个项目）：
          </p>
          <div className="material-options">
            {library.data?.items
              .filter(
                (item) => !project.materials.some((m) => m.videoId === item.id),
              )
              .map((item) => (
                <label key={item.id} className="material-option">
                  <input
                    type="checkbox"
                    checked={picked.has(item.id)}
                    onChange={() =>
                      setPicked((previous) => {
                        const next = new Set(previous);
                        next.has(item.id)
                          ? next.delete(item.id)
                          : next.add(item.id);
                        return next;
                      })
                    }
                  />
                  <Cover url={item.coverUrl} alt={item.title} />
                  <span>{item.title}</span>
                </label>
              ))}
          </div>
          <div className="form-actions">
            <button className="btn" onClick={() => setAddOpen(false)}>
              取消
            </button>
            <button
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
          return (
            <div key={material.videoId} className="material-row">
              <Cover url={v?.coverUrl} alt={v?.title || ""} />
              <div>
                <p>
                  <strong>{v?.title || material.videoId}</strong>
                </p>
                <p className="field-help">
                  {v?.authorName || "本地视频"} · {date(material.addedAt)}
                </p>
              </div>
              <button
                className="text-button"
                onClick={() =>
                  go(`transcript/${encodeURIComponent(material.videoId)}`)
                }
              >
                文案
              </button>
              <button
                className="text-button"
                onClick={() =>
                  go(`full/${encodeURIComponent(material.videoId)}`)
                }
              >
                全片
              </button>
              <button
                className="text-button"
                onClick={() =>
                  go(`detail/${encodeURIComponent(material.videoId)}`)
                }
              >
                开头
              </button>
              <button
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
    </div>
  );
}
