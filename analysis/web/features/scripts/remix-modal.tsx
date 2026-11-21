import { useEffect, useRef, useState } from "react";
import { date, duration, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { Cover } from "../../shared/components";
import { Icon } from "../../shared/icons";
import type { Video, VideoScript } from "../../shared/types";

export interface RemixScene {
  id: string;
  shotType?: string;
  画面: string;
  台词: string;
  字幕?: string;
  素材需求?: string;
  durationSec?: number;
}

export interface RemixScriptResult {
  id?: string;
  title: string;
  targetTopic: string;
  sourceVideoId: string;
  sourceVideoTitle: string;
  hookTechnique: string;
  coreAngle: string;
  estimatedDurationSec: number;
  scenes: RemixScene[];
}

export function RemixScriptModal({
  video,
  onClose,
}: {
  video: Video;
  onClose: () => void;
}) {
  const { notify } = useWorkbench();
  const dialogRef = useRef<HTMLDialogElement>(null);

  // 表单状态
  const [topic, setTopic] = useState("");
  const [sellingPoints, setSellingPoints] = useState("");
  const [tone, setTone] = useState("真实自用口播测评");
  const [targetAudience, setTargetAudience] = useState("");

  // 运行与交互状态
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedTeleprompter, setCopiedTeleprompter] = useState(false);

  // 持久化历史列表与当前选中的版本
  const [historyScripts, setHistoryScripts] = useState<VideoScript[]>([]);
  const [activeScriptId, setActiveScriptId] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [activeScenes, setActiveScenes] = useState<RemixScene[]>([]);
  const [viewMode, setViewMode] = useState<"scenes" | "teleprompter">("scenes");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    dialogRef.current?.showModal();
    void loadHistory();
    return () => dialogRef.current?.close();
  }, []);

  async function loadHistory() {
    setLoadingHistory(true);
    try {
      const res = await api<{
        ok: boolean;
        items?: VideoScript[];
        scripts?: VideoScript[];
      }>(`/api/videos/${encodeURIComponent(video.id)}/scripts`);
      const list = res.items || res.scripts || [];
      if (list.length > 0) {
        setHistoryScripts(list);
        // 默认激活最新一条
        setActiveScriptId(list[0].id);
        setActiveScenes(list[0].scenes || []);
        setIsCreatingNew(false);
      } else {
        setHistoryScripts([]);
        setIsCreatingNew(true);
      }
    } catch (err) {
      console.warn("加载历史仿写版本失败", err);
      setIsCreatingNew(true);
    } finally {
      setLoadingHistory(false);
    }
  }

  // 切换选中的历史版本
  function selectScript(script: VideoScript) {
    setActiveScriptId(script.id);
    setActiveScenes(script.scenes || []);
    setIsCreatingNew(false);
    setError("");
  }

  // 当前激活展示的脚本
  const currentScript: VideoScript | null =
    historyScripts.find((s) => s.id === activeScriptId) ||
    historyScripts[0] ||
    null;

  async function handleGenerate() {
    if (!topic.trim()) {
      setError("请填写本次仿写的目标主题或产品名称。");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await api<{ ok: boolean; result: RemixScriptResult }>(
        `/api/videos/${encodeURIComponent(video.id)}/remix-script`,
        {
          method: "POST",
          body: JSON.stringify({
            topic: topic.trim(),
            sellingPoints: sellingPoints.trim(),
            tone,
            targetAudience: targetAudience.trim(),
          }),
        },
      );
      if (res.result) {
        notify("分镜脚本仿写已生成并保存！原片黄金开头与叙事节奏已就绪。");
        const newlyGenerated: VideoScript = {
          id: res.result.id || `script_${Date.now()}`,
          videoId: video.id,
          title: res.result.title,
          topic: res.result.targetTopic || topic.trim(),
          sellingPoints: sellingPoints.trim(),
          tone,
          targetAudience: targetAudience.trim(),
          hookTechnique: res.result.hookTechnique,
          coreAngle: res.result.coreAngle,
          estimatedDurationSec: res.result.estimatedDurationSec,
          scenes: res.result.scenes || [],
          createdAt: (res.result as any).createdAt || Date.now(),
        };

        // 立即展示生成的脚本，绝不等待，防止由于异步读取延迟退回表单
        setActiveScriptId(newlyGenerated.id);
        setActiveScenes(newlyGenerated.scenes);
        setHistoryScripts((prev) => [
          newlyGenerated,
          ...prev.filter((p) => p.id !== newlyGenerated.id),
        ]);
        setIsCreatingNew(false);

        // 后台重新拉取数据库最新历史列表
        try {
          const refreshed = await api<{
            ok: boolean;
            items?: VideoScript[];
            scripts?: VideoScript[];
          }>(`/api/videos/${encodeURIComponent(video.id)}/scripts`);
          const list = refreshed.items || refreshed.scripts || [];
          if (list.length > 0) {
            setHistoryScripts(list);
            setActiveScriptId(list[0].id);
            setActiveScenes(list[0].scenes || []);
          }
        } catch (e) {
          console.warn("后台刷新历史版本失败", e);
        }
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDeleteCurrentScript() {
    if (!currentScript) return;
    if (!window.confirm(`确定删除版本“${currentScript.topic || currentScript.title}”的分镜脚本吗？`)) {
      return;
    }
    setDeletingId(currentScript.id);
    try {
      await api(`/api/video-scripts/${encodeURIComponent(currentScript.id)}`, {
        method: "DELETE",
      });
      notify("已删除该版本分镜脚本。");
      const nextList = historyScripts.filter((s) => s.id !== currentScript.id);
      setHistoryScripts(nextList);
      if (nextList.length > 0) {
        setActiveScriptId(nextList[0].id);
        setActiveScenes(nextList[0].scenes || []);
      } else {
        setActiveScriptId(null);
        setActiveScenes([]);
        setIsCreatingNew(true);
      }
    } catch (err) {
      notify(`删除失败: ${errorText(err)}`);
    } finally {
      setDeletingId(null);
    }
  }

  function handleCopyFullScript() {
    if (!currentScript) return;
    const textLines: string[] = [];
    textLines.push(`【分镜脚本】${currentScript.title}`);
    textLines.push(`【参考原视频】${video.title || "对标素材"}`);
    textLines.push(`【钩子手法】${currentScript.hookTechnique || "黄金开头钩子"}`);
    textLines.push(`【切入角度】${currentScript.coreAngle || "核心痛点共鸣"}`);
    textLines.push(`【预估时长】约 ${currentScript.estimatedDurationSec} 秒`);
    textLines.push("\n───────────────────────────────\n");

    activeScenes.forEach((s, idx) => {
      textLines.push(
        `镜头 ${idx + 1} [${s.shotType || "中景"}]${s.durationSec ? ` · 约 ${s.durationSec}s` : ""}`,
      );
      textLines.push(`【画面】${s.画面 || "无"}`);
      textLines.push(`【台词】${s.台词 || "无"}`);
      if (s.字幕) textLines.push(`【字幕】${s.字幕}`);
      if (s.素材需求) textLines.push(`【素材/道具】${s.素材需求}`);
      textLines.push("");
    });

    navigator.clipboard
      .writeText(textLines.join("\n"))
      .then(() => {
        setCopied(true);
        notify("分镜脚本全文已复制到剪贴板！");
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {
        notify("复制失败，请手动选择复制。");
      });
  }

  // 复制纯口播文稿
  function handleCopyTeleprompter() {
    if (!activeScenes.length) return;
    const spokenLines = activeScenes
      .map((s, idx) => `[镜头${idx + 1}] ${s.台词 || ""}`)
      .join("\n\n");

    navigator.clipboard
      .writeText(spokenLines)
      .then(() => {
        setCopiedTeleprompter(true);
        notify("纯口播录制文稿已复制！可直接粘贴到手机提词器中。");
        setTimeout(() => setCopiedTeleprompter(false), 2000);
      })
      .catch(() => {
        notify("复制失败，请手动选中文稿复制。");
      });
  }

  function handleDownloadMarkdown() {
    if (!currentScript) return;
    const lines: string[] = [];
    lines.push(`# ${currentScript.title}\n`);
    lines.push(`- **参考原视频**：${video.title || "对标素材"}`);
    lines.push(`- **借鉴钩子手法**：${currentScript.hookTechnique}`);
    lines.push(`- **核心切入痛点**：${currentScript.coreAngle}`);
    lines.push(`- **预估时长**：约 ${currentScript.estimatedDurationSec} 秒\n`);
    lines.push(`## 分镜详细清单\n`);
    lines.push(`| 镜头号 | 景别机位 | 画面呈现 | 口播台词 | 屏幕花字 | 拍摄/素材提示 | 时长 |`);
    lines.push(`| :--- | :--- | :--- | :--- | :--- | :--- | :--- |`);

    activeScenes.forEach((s, idx) => {
      const shot = (s.shotType || "中景").replace(/\|/g, "/");
      const visual = (s.画面 || "").replace(/\|/g, "/").replace(/\n/g, " ");
      const audio = (s.台词 || "").replace(/\|/g, "/").replace(/\n/g, " ");
      const sub = (s.字幕 || "").replace(/\|/g, "/").replace(/\n/g, " ");
      const req = (s.素材需求 || "").replace(/\|/g, "/").replace(/\n/g, " ");
      const dur = s.durationSec ? `${s.durationSec}s` : "-";
      lines.push(
        `| S${idx + 1} | ${shot} | ${visual} | ${audio} | ${sub} | ${req} | ${dur} |`,
      );
    });

    lines.push(`\n## 纯口播提词文稿\n`);
    activeScenes.forEach((s, idx) => {
      lines.push(`**镜头 ${idx + 1}**：${s.台词 || ""}\n`);
    });

    const blob = new Blob([lines.join("\n")], {
      type: "text/markdown;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${currentScript.title || "仿写分镜脚本"}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify("Markdown 分镜表已下载。");
  }

  function updateScene(index: number, field: keyof RemixScene, value: any) {
    const nextScenes = [...activeScenes];
    nextScenes[index] = { ...nextScenes[index], [field]: value };
    setActiveScenes(nextScenes);
  }

  // 纯口播文稿总字数
  const totalSpokenCharacters = activeScenes.reduce(
    (acc, scene) => acc + (scene.台词 ? scene.台词.replace(/\s+/g, "").length : 0),
    0,
  );

  return (
    <dialog
      ref={dialogRef}
      className="remix-modal-dialog"
      onCancel={(e) => {
        if (loading) e.preventDefault();
        else onClose();
      }}
      onClick={(e) => {
        if (loading) return; // 生成中防止误触关闭
        if (e.target === dialogRef.current) {
          const rect = dialogRef.current.getBoundingClientRect();
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          ) {
            onClose();
          }
        }
      }}
    >
      <div className="remix-modal-head">
        <div className="remix-modal-title">
          <Icon name="spark" />
          <h2>单视频仿写分镜脚本</h2>
          <span className="subtle-tag">无需建研究项目 · 1v1 结构复刻</span>
        </div>
        <button
          className="icon-button"
          onClick={onClose}
          disabled={loading}
          aria-label="关闭弹窗"
        >
          <Icon name="close" />
        </button>
      </div>

      <div className="remix-modal-body">
        {/* 对标原视频微缩参考卡片 */}
        <div className="remix-reference-card">
          <div className="remix-ref-cover">
            <Cover url={video.coverUrl} alt={video.title} />
          </div>
          <div className="remix-ref-info">
            <div className="remix-ref-badge">
              <span>参考对标源视频</span>
              {video.durationMs ? (
                <span className="duration-tag">{duration(video.durationMs)}</span>
              ) : null}
            </div>
            <p className="remix-ref-title" title={video.title}>
              {video.title}
            </p>
            <div className="remix-ref-meta">
              <span>作者：{video.authorName || "本地素材"}</span>
              <span>采集：{date(video.collectedAt).split(" ")[0]}</span>
              {video.latestAnalysisId && (
                <span className="ref-analyzed-tag">✓ 已含开头钩子数据</span>
              )}
              {video.latestFullAnalysisId && (
                <span className="ref-analyzed-tag">✓ 已含全片结构数据</span>
              )}
            </div>
          </div>
        </div>

        {/* 历史版本切换栏（有已保存历史时始终呈现） */}
        {historyScripts.length > 0 && (
          <div className="remix-versions-bar">
            <div className="version-tabs-scroll">
              <span className="version-bar-label">
                <Icon name="clock" /> 历史版本 ({historyScripts.length}):
              </span>
              {historyScripts.map((item, idx) => {
                const isActive = item.id === activeScriptId && !isCreatingNew;
                const vNum = historyScripts.length - idx;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`version-pill-btn ${isActive ? "active" : ""}`}
                    disabled={loading}
                    onClick={() => selectScript(item)}
                    title={`点击查看 v${vNum}：${item.topic || item.title}`}
                  >
                    <span>v{vNum} · {item.topic || item.title}</span>
                    <small>{date(item.createdAt).split(" ")[1] || ""}</small>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className={`btn small ${isCreatingNew ? "primary" : "primary-outline"}`}
              disabled={loading}
              onClick={() => {
                setIsCreatingNew(true);
                setError("");
              }}
              title="调整主题和卖点，仿写新的分镜版本"
            >
              <Icon name="spark" />
              <span>+ 仿写新版本</span>
            </button>
          </div>
        )}

        {error && (
          <div className="remix-error-banner">
            <Icon name="error" />
            <span>{error}</span>
          </div>
        )}

        {isCreatingNew || !currentScript ? (
          /* 表单配置区 */
          <div className="remix-form-section">
            <label className="form-field">
              <span className="field-label-required">我的仿写主题 / 新产品名称</span>
              <input
                className="text-input"
                value={topic}
                placeholder="例如：给程序员推荐一款超舒服的降噪耳机 / 护肤小白避坑指南"
                disabled={loading}
                onChange={(e) => setTopic(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) void handleGenerate();
                }}
              />
            </label>

            <label className="form-field">
              <span>核心卖点 / 关键事实（选填）</span>
              <textarea
                className="text-input remix-textarea"
                value={sellingPoints}
                placeholder="例如：40dB主动降噪、佩戴不压耳根、单次续航40小时、活动半价（AI 将根据这些卖点替换原视频对应位置）"
                disabled={loading}
                onChange={(e) => setSellingPoints(e.target.value)}
              />
            </label>

            <div className="form-grid-row">
              <label className="form-field">
                <span>视频风格偏好（可直接自定义手写）</span>
                <input
                  className="text-input"
                  value={tone}
                  placeholder="可自由输入风格，如：真实测评、咆哮反差、方言搞笑..."
                  disabled={loading}
                  onChange={(e) => setTone(e.target.value)}
                />
                <div className="preset-tone-tags">
                  {[
                    "真实自用口播测评",
                    "痛点强烈共鸣反转",
                    "干货科普硬核拆解",
                    "沉浸式开箱体验",
                    "幽默接地气剧情",
                    "高赞大白话口播",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`tone-pill-btn ${tone === preset ? "active" : ""}`}
                      disabled={loading}
                      onClick={() => setTone(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </label>

              <label className="form-field">
                <span>目标受众画像（选填）</span>
                <input
                  className="text-input"
                  value={targetAudience}
                  placeholder="例如：久坐打工人、熬夜考研党、宝妈"
                  disabled={loading}
                  onChange={(e) => setTargetAudience(e.target.value)}
                />
              </label>
            </div>

            {loading && (
              <div className="remix-loading-box">
                <Icon name="refresh" />
                <div className="remix-loading-texts">
                  <p className="loading-lead">正在解构原视频爆款节奏并提取黄金开头钩子...</p>
                  <p className="loading-sub">
                    深度迁移视觉反差、文案痛点与转化逻辑，生成分镜中，并持久化保存落盘...
                  </p>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* 生成结果展示区 */
          <div className="remix-result-section">
            <div className="remix-result-header">
              <div className="remix-result-meta">
                <div className="remix-meta-top-row">
                  <h3>{currentScript.title}</h3>
                  <button
                    type="button"
                    className="btn-icon danger-hover"
                    disabled={deletingId === currentScript.id}
                    onClick={() => void handleDeleteCurrentScript()}
                    title="删除此版本脚本记录"
                  >
                    <Icon name="trash" />
                  </button>
                </div>
                <div className="remix-result-tags">
                  <span className="badge-pill hook-pill">
                    <Icon name="spark" />
                    钩子：{currentScript.hookTechnique}
                  </span>
                  <span className="badge-pill duration-pill">
                    ⏱️ 预估时长：约 {currentScript.estimatedDurationSec} 秒
                  </span>
                  <span className="badge-pill scene-count-pill">
                    🎬 共 {activeScenes.length} 个分镜
                  </span>
                  <span className="badge-pill character-count-pill">
                    📝 台词约 {totalSpokenCharacters} 字
                  </span>
                </div>
                {currentScript.coreAngle && (
                  <p className="remix-angle-desc">
                    <strong>核心痛点切入：</strong>
                    {currentScript.coreAngle}
                  </p>
                )}
              </div>

              <div className="remix-actions-toolbar">
                <button
                  className="btn primary"
                  onClick={handleCopyFullScript}
                  title="复制为标准脚本文本"
                >
                  <Icon name="check" />
                  {copied ? "已复制全文！" : "复制完整分镜"}
                </button>
                <button
                  className="btn"
                  onClick={handleDownloadMarkdown}
                  title="下载为 Markdown 分镜表格及提词稿"
                >
                  <Icon name="folder" />
                  导出 Markdown
                </button>
              </div>
            </div>

            {/* 视图模式切换：拍摄分镜表 vs 纯口播提词文稿 */}
            <div className="remix-view-tabs">
              <button
                type="button"
                className={`remix-view-tab ${viewMode === "scenes" ? "active" : ""}`}
                onClick={() => setViewMode("scenes")}
              >
                <Icon name="view" />
                <span>🎬 拍摄分镜表 ({activeScenes.length} 镜)</span>
              </button>
              <button
                type="button"
                className={`remix-view-tab ${viewMode === "teleprompter" ? "active" : ""}`}
                onClick={() => setViewMode("teleprompter")}
              >
                <Icon name="comment" />
                <span>📄 纯口播录制文稿（提词器）</span>
              </button>
            </div>

            {viewMode === "scenes" ? (
              /* 结构化分镜列表卡片 */
              <div className="remix-scenes-list">
                {activeScenes.map((scene, idx) => (
                  <div key={scene.id || idx} className="remix-scene-card">
                    <div className="scene-card-head">
                      <div className="scene-number-badge">
                        <span className="scene-num">镜 {idx + 1}</span>
                        <span className="scene-shot-type">
                          {scene.shotType || "中景"}
                        </span>
                        {scene.durationSec ? (
                          <span className="scene-sec">约 {scene.durationSec}s</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="scene-card-content">
                      {/* 画面与运镜 */}
                      <div className="scene-field-block visual-block">
                        <span className="scene-field-title">
                          <Icon name="view" /> 画面视觉与运镜
                        </span>
                        <textarea
                          className="scene-inline-edit"
                          rows={2}
                          value={scene.画面 || ""}
                          onChange={(e) =>
                            updateScene(idx, "画面", e.target.value)
                          }
                        />
                      </div>

                      {/* 口播台词 */}
                      <div className="scene-field-block audio-block">
                        <span className="scene-field-title">
                          <Icon name="comment" /> 口播台词（大白话口播）
                        </span>
                        <textarea
                          className="scene-inline-edit highlight-audio"
                          rows={2}
                          value={scene.台词 || ""}
                          onChange={(e) =>
                            updateScene(idx, "台词", e.target.value)
                          }
                        />
                      </div>

                      {/* 屏幕字幕与素材需求 */}
                      <div className="scene-footer-fields">
                        <div className="scene-sub-field">
                          <span className="scene-sub-title">屏幕花字字幕：</span>
                          <input
                            className="scene-sub-input"
                            value={scene.字幕 || ""}
                            placeholder="无字幕花字"
                            onChange={(e) =>
                              updateScene(idx, "字幕", e.target.value)
                            }
                          />
                        </div>
                        <div className="scene-sub-field">
                          <span className="scene-sub-title">道具/B-roll：</span>
                          <input
                            className="scene-sub-input"
                            value={scene.素材需求 || ""}
                            placeholder="真人实拍"
                            onChange={(e) =>
                              updateScene(idx, "素材需求", e.target.value)
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              /* 纯口播录制文稿（提词器模式） */
              <div className="remix-teleprompter-view">
                <div className="teleprompter-bar">
                  <div className="teleprompter-info">
                    <span>总字数：<strong>{totalSpokenCharacters}</strong> 字</span>
                    <span>预计朗读用时：<strong>约 {Math.ceil(totalSpokenCharacters / 3.8)}</strong> 秒</span>
                    <span className="teleprompter-hint">适合直接复制或投屏手机提词器口播录制</span>
                  </div>
                  <button
                    type="button"
                    className="btn primary small"
                    onClick={handleCopyTeleprompter}
                  >
                    <Icon name="check" />
                    {copiedTeleprompter ? "已复制提词稿！" : "一键复制提词稿"}
                  </button>
                </div>
                <div className="teleprompter-content">
                  {activeScenes.map((scene, idx) => (
                    <div key={scene.id || idx} className="teleprompter-paragraph">
                      <div className="teleprompter-scene-tag">
                        镜 {idx + 1} · {scene.shotType || "口播"}
                      </div>
                      <p className="teleprompter-text">{scene.台词 || "（无台词）"}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="remix-modal-foot">
        <button className="btn" onClick={onClose} disabled={loading}>
          关闭
        </button>
        {isCreatingNew && (
          <button
            className="btn primary"
            disabled={loading || !topic.trim()}
            onClick={() => void handleGenerate()}
          >
            <Icon name="spark" />
            {loading ? "正在生成分镜..." : "开始生成仿写分镜"}
          </button>
        )}
      </div>
    </dialog>
  );
}
