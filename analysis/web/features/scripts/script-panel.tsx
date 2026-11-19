import { useEffect, useState } from "react";
import { date, modeLabel, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner } from "../../shared/components";
import type { ProjectDetail, ScriptVersion } from "../../shared/types";
export function ScriptPanel({ project }: { project: ProjectDetail }) {
  const { refresh, notify } = useWorkbench();
  const versions = project.scripts;
  const [selectedId, setSelectedId] = useState<string>("");
  const selected =
    versions.find((item) => item.id === selectedId) || versions[0];
  const [view, setView] = useState<"table" | "text">("table");
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [patchNote, setPatchNote] = useState("");
  const [chosenScenes, setChosenScenes] = useState<string[]>([]);
  useEffect(() => {
    if (selected) setDraft(JSON.parse(JSON.stringify(selected.content)));
    setChosenScenes([]);
  }, [selectedId, versions.length]);
  function updateScene(id: string, field: string, value: string) {
    setDraft((previous) => ({
      ...previous,
      scenes: ((previous.scenes as any[]) || []).map((scene: any) =>
        String(scene.id) === id ? { ...scene, [field]: value } : scene,
      ),
    }));
  }
  async function saveNewVersion() {
    setBusy(true);
    setError("");
    try {
      const result = selected
        ? await api<ScriptVersion>(
            `/api/scripts/${encodeURIComponent(selected.id)}/versions`,
            { method: "POST", body: JSON.stringify({ content: draft }) },
          )
        : await api<ScriptVersion>(
            `/api/projects/${encodeURIComponent(project.id)}/scripts`,
            { method: "POST", body: JSON.stringify({ content: draft }) },
          );
      setSelectedId(result.id);
      refresh();
      notify(`脚本已保存为 v${result.version}。`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function applyPatch() {
    if (!selected || !patchNote.trim()) return;
    setBusy(true);
    setError("");
    try {
      const sceneIds = chosenScenes;
      if (!sceneIds.length) throw new Error("请勾选要改写的分镜。");
      if (JSON.stringify(draft) !== JSON.stringify(selected.content))
        throw new Error("请先保存当前人工编辑，再进行 AI 局部改写。");
      const result = await api<ScriptVersion>(
        `/api/scripts/${encodeURIComponent(selected.id)}/patches`,
        {
          method: "POST",
          body: JSON.stringify({ sceneIds, patch: patchNote.trim() }),
        },
      );
      setSelectedId(result.id);
      setPatchNote("");
      refresh();
      notify(`局部修改已保存为 v${result.version}。`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const scenes = (draft.scenes as any[]) || [];
  const fullText = scenes.map((scene) => scene.台词 || "").join("\n");
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>分镜脚本</h2>
        <div className="view-toggle">
          <button
            className={`btn small ${view === "table" ? "primary" : ""}`}
            onClick={() => setView("table")}
          >
            分镜表格
          </button>
          <button
            className={`btn small ${view === "text" ? "primary" : ""}`}
            onClick={() => setView("text")}
          >
            连续口播稿
          </button>
        </div>
      </div>
      <ErrorBanner error={error} />
      {selected ? (
        <>
          <div className="script-meta">
            <select
              className="version-select"
              value={selected.id}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {versions.map((item) => (
                <option key={item.id} value={item.id}>
                  v{item.version} ·{" "}
                  {modeLabel(
                    item.source === "user"
                      ? "hook"
                      : item.source === "patch"
                        ? "full"
                        : "transcript",
                  ) === "开头分析"
                    ? "人工编辑"
                    : item.source === "patch"
                      ? "局部修改"
                      : "Agent 生成"}{" "}
                  · {date(item.createdAt)}
                </option>
              ))}
            </select>
            <span className="field-help">
              人工编辑会保存为新版本，历史不覆盖。
            </span>
          </div>
          {view === "table" ? (
            <div className="scene-table">
              {scenes.map((scene: any) => (
                <div key={String(scene.id)} className="scene-row">
                  <label className="scene-id">
                    <input
                      type="checkbox"
                      aria-label={`选择分镜${scene.id}`}
                      checked={chosenScenes.includes(String(scene.id))}
                      onChange={(e) =>
                        setChosenScenes((v) =>
                          e.target.checked
                            ? [...v, String(scene.id)]
                            : v.filter((id) => id !== String(scene.id)),
                        )
                      }
                    />
                    {String(scene.id)}
                  </label>
                  <label>
                    画面
                    <textarea
                      value={scene.画面 || ""}
                      onChange={(event) =>
                        updateScene(
                          String(scene.id),
                          "画面",
                          event.target.value,
                        )
                      }
                    />
                  </label>
                  <label>
                    台词
                    <textarea
                      value={scene.台词 || ""}
                      onChange={(event) =>
                        updateScene(
                          String(scene.id),
                          "台词",
                          event.target.value,
                        )
                      }
                    />
                  </label>
                  <label>
                    字幕
                    <textarea
                      value={scene.字幕 || ""}
                      onChange={(event) =>
                        updateScene(
                          String(scene.id),
                          "字幕",
                          event.target.value,
                        )
                      }
                    />
                  </label>
                  <label>
                    素材需求
                    <textarea
                      value={scene.素材需求 || ""}
                      onChange={(event) =>
                        updateScene(
                          String(scene.id),
                          "素材需求",
                          event.target.value,
                        )
                      }
                    />
                  </label>
                  {scene.patch && (
                    <p className="warning-note">局部修改：{scene.patch.text}</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <textarea
              className="transcript-editor"
              value={fullText}
              onChange={(event) => {
                const lines = event.target.value.split("\n");
                setDraft((previous) => ({
                  ...previous,
                  scenes: scenes.map((scene: any, index: number) => ({
                    ...scene,
                    台词: lines[index] ?? "",
                  })),
                }));
              }}
            />
          )}
          <div className="form-actions">
            <input
              className="patch-input"
              value={patchNote}
              placeholder="局部修改说明（如：开头换一种表达，后面顺序保留）"
              onChange={(event) => setPatchNote(event.target.value)}
            />
            <button
              className="btn"
              disabled={busy || !patchNote.trim()}
              onClick={() => void applyPatch()}
            >
              按说明局部修改
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void saveNewVersion()}
            >
              {busy ? "保存中" : "保存新版本"}
            </button>
          </div>
        </>
      ) : (
        <p className="field-help">
          还没有脚本。Agent 在创作要求与结构确认后会生成分镜草稿；也可以先确认
          brief 与 outline。
        </p>
      )}
    </div>
  );
}
