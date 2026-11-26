import { useEffect, useState } from "react";
import { date, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { ProjectDetail, ScriptVersion } from "../../shared/types";

export function ScriptPanel({ project }: { project: ProjectDetail }) {
  const { refresh, notify } = useWorkbench();
  const versions = project.scripts;
  const [selectedId, setSelectedId] = useState<string>("");
  const selected =
    versions.find((item) => item.id === selectedId) || versions[0];
  const [view, setView] = useState<"table" | "text">("table");
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [patchNote, setPatchNote] = useState("");
  const [chosenScenes, setChosenScenes] = useState<string[]>([]);

  // 仅当切换版本或尚未产生本地未保存修改时同步最新内容，避免被后台轮询覆盖编辑
  useEffect(() => {
    if (selected && !dirty) {
      setDraft(JSON.parse(JSON.stringify(selected.content)));
      setChosenScenes([]);
    }
  }, [selected?.id, dirty]);

  function handleSelectVersion(id: string) {
    setSelectedId(id);
    setDirty(false);
    setChosenScenes([]);
    const target = versions.find((item) => item.id === id);
    if (target) setDraft(JSON.parse(JSON.stringify(target.content)));
  }

  function updateScene(id: string, field: string, value: string) {
    setDirty(true);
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
      setDirty(false);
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
      setDirty(false);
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

  async function copyContent(mode: "spoken" | "full") {
    const text =
      mode === "spoken"
        ? scenes
            .map((scene) => String(scene.台词 || "").trim())
            .filter(Boolean)
            .join("\n")
        : scenes
            .map(
              (scene) =>
                `[${scene.id}]\n画面：${scene.画面 || ""}\n台词：${scene.台词 || ""}\n字幕：${scene.字幕 || ""}\n素材需求：${scene.素材需求 || ""}`,
            )
            .join("\n\n");
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      notify(mode === "spoken" ? "已复制连续口播稿。" : "已复制完整分镜脚本。");
    } catch {
      notify("复制失败，请手动选中复制。");
    }
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>分镜脚本</h2>
        <div className="view-toggle">
          {selected && (
            <>
              <button
                type="button"
                className="btn small quiet"
                onClick={() => void copyContent("spoken")}
              >
                <Icon name="copy" />
                复制口播
              </button>
              <button
                type="button"
                className="btn small quiet"
                onClick={() => void copyContent("full")}
              >
                <Icon name="copy" />
                复制分镜
              </button>
            </>
          )}
          <button
            type="button"
            className={`btn small ${view === "table" ? "primary" : ""}`}
            onClick={() => setView("table")}
          >
            分镜表格
          </button>
          <button
            type="button"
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
              onChange={(event) => handleSelectVersion(event.target.value)}
            >
              {versions.map((item) => (
                <option key={item.id} value={item.id}>
                  v{item.version} ·{" "}
                  {item.source === "user"
                    ? "人工编辑"
                    : item.source === "patch"
                      ? "局部修改"
                      : "Agent 生成"}{" "}
                  · {date(item.createdAt)}
                </option>
              ))}
            </select>
            <span className="field-help">
              {dirty ? "有未保存修改 · " : ""}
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
                    <span>镜头 {String(scene.id)}</span>
                  </label>
                  <div className="scene-fields-grid">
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
                  </div>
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
                setDirty(true);
                const lines = event.target.value.split("\n");
                setDraft((previous) => ({
                  ...previous,
                  scenes: scenes.map((scene: any, index: number) => ({
                    ...scene,
                    台词:
                      index === scenes.length - 1
                        ? lines.slice(index).join("\n")
                        : (lines[index] ?? ""),
                  })),
                }));
              }}
            />
          )}
          <div className="form-actions">
            <input
              className="patch-input"
              value={patchNote}
              placeholder="局部修改说明（勾选镜头后输入，如：开头换一种表达）"
              onChange={(event) => setPatchNote(event.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy || !patchNote.trim()}
              onClick={() => void applyPatch()}
            >
              按说明局部修改
            </button>
            <button
              type="button"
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
