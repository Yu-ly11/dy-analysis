import { date, duration, go, quantity, statusClass, statusLabel } from "../../../app/state";
import { Cover } from "../../../shared/components";
import { Icon } from "../../../shared/icons";
import type { Video } from "../../../shared/types";
import type { BatchOption } from "./library-hero";

interface VideoCardProps {
  /** 视频数据项 */
  video: Video;
  /** 是否已被选中 */
  isSelected: boolean;
  /** 所有采集批次，用于反查批次标签 */
  collectionBatches: BatchOption[];
  /** 是否处于提交中（全局禁用动作按钮） */
  submitting: boolean;
  /** 切换选中状态的回调 */
  onToggle: (id: string) => void;
  /** 打开预览弹窗的回调 */
  onPreview: (video: Video) => void;
  /** 单个分析开头的回调 */
  onAnalyze: (id: string) => void;
  /** 仿写分镜脚本的回调 */
  onRemix?: (video: Video) => void;
}

/**
 * 视频卡片组件 (VideoCard)
 * 渲染单个视频的封面图、状态指示、作者指标以及快捷操作入口
 */
export function VideoCard({
  video,
  isSelected,
  collectionBatches,
  submitting,
  onToggle,
  onPreview,
  onAnalyze,
  onRemix,
}: VideoCardProps) {
  const isSelectDisabled =
    video.isImage || ["queued", "running"].includes(video.status);

  // 解析采集批次显示文本
  const batchLabel =
    video.keyword ||
    collectionBatches.find((batch) => batch.id === video.batchId)?.label ||
    collectionBatches.find((batch) => batch.id === video.batchId)?.name ||
    (video.localMediaPath ? "本地上传" : "采集素材");

  // 状态图标映射
  const statusIcon =
    video.status === "completed"
      ? "check"
      : video.status === "failed"
        ? "error"
        : "clock";

  // 分析状态细分显示：全片分析已完整覆盖开头与全文
  const analysisBadgeText = (() => {
    if (video.isImage) return "图集";
    if (video.status === "completed") {
      if (video.latestFullAnalysisId) {
        return "全片已析";
      }
      if (video.latestAnalysisId) {
        return "开头已析";
      }
      return "已分析";
    }
    return statusLabel(video.status);
  })();

  // 是否已有任一分析结果
  const hasAnalysis = Boolean(video.latestAnalysisId || video.latestFullAnalysisId);
  // 跳转路径：优先全片分析页面（如果只有开头则跳开头详情）
  const analysisRoute = video.latestFullAnalysisId
    ? `full/${encodeURIComponent(video.id)}`
    : `detail/${encodeURIComponent(video.id)}`;

  return (
    <article
      className={`video-card ${isSelected ? "selected" : ""}`}
      aria-label={`视频：${video.title || "未命名视频"}`}
    >
      {/* 封面区域 */}
      <div className="cover-wrap">
        {/* 多选勾选框 */}
        <label
          className={`cover-check ${isSelectDisabled ? "disabled" : ""}`}
          title={isSelectDisabled ? "处理中或图集不支持批量勾选" : "勾选以进行批量操作"}
        >
          <input
            type="checkbox"
            checked={isSelected}
            aria-label={`选择视频：${video.title || "未命名"}`}
            disabled={isSelectDisabled}
            onChange={() => onToggle(video.id)}
          />
        </label>

        {/* 封面点击预览按钮 */}
        <button
          type="button"
          className="cover-open"
          onClick={() => onPreview(video)}
          aria-label={`预览视频：${video.title || "未命名"}`}
        >
          <Cover url={video.coverUrl} alt={video.title || "视频封面"} />
          <span className="cover-play" aria-hidden="true">
            <Icon name="play" />
          </span>
        </button>

        {/* 视频状态角标 */}
        <span
          className={`card-state ${statusClass(video.status)}`}
          title={`状态：${analysisBadgeText}`}
        >
          <Icon name={statusIcon} />
          <span>{analysisBadgeText}</span>
        </span>

        {/* 视频时长 */}
        {video.durationMs !== undefined && video.durationMs > 0 && (
          <span className="duration" aria-label={`时长 ${duration(video.durationMs)}`}>
            {duration(video.durationMs)}
          </span>
        )}
      </div>

      {/* 信息主体区域 */}
      <div className="card-body">
        {/* 标题（防超长撑破，限制两行溢出省略） */}
        <button
          type="button"
          className="card-title"
          onClick={() => onPreview(video)}
          title={video.title || "未命名视频"}
        >
          {video.title || "未命名视频"}
        </button>

        {/* 作者与日期行 */}
        <div className="author-line">
          <span className="author-avatar" aria-hidden="true">
            {video.authorName?.[0] || "影"}
          </span>
          <span className="author-name" title={video.authorName || "本地视频"}>
            {video.authorName || "本地视频"}
          </span>
          <span className="author-date">
            {date(video.collectedAt).split(" ")[0]}
          </span>
        </div>

        {/* 互动指标（点赞、评论、收藏） */}
        <div className="metrics" aria-label="视频数据指标">
          <span className="metric" title={`点赞：${video.likes ?? "未提供"}`}>
            <Icon name="heart" />
            <span>{quantity(video.likes)}</span>
          </span>
          <span className="metric" title={`评论：${video.comments ?? "未提供"}`}>
            <Icon name="comment" />
            <span>{quantity(video.comments)}</span>
          </span>
          <span className="metric" title={`收藏：${video.saves ?? "未提供"}`}>
            <Icon name="bookmark" />
            <span>{quantity(video.saves)}</span>
          </span>
        </div>

        {/* 卡片底栏：批次标签与操作按钮 */}
        <div className="card-footer">
          <span className="batch-label" title={batchLabel}>
            {batchLabel}
          </span>

          <div className="card-actions-wrapper">
            {!video.isImage && onRemix && (
              <button
                type="button"
                className="card-action text-link remix-pill-btn"
                onClick={() => onRemix(video)}
                title="查看或仿写该视频的分镜脚本"
              >
                <Icon name="spark" />
                <span>分镜脚本</span>
              </button>
            )}
            {hasAnalysis ? (
              <button
                type="button"
                className="card-action text-link"
                onClick={() => go(analysisRoute)}
                title="查看分析详情"
              >
                <span>查看分析</span>
                <Icon name="chevron" />
              </button>
            ) : ["queued", "running"].includes(video.status) ? (
              <button
                type="button"
                className="card-action text-link"
                onClick={() => go("tasks")}
                title="查看任务进度"
              >
                <span>查看进度</span>
                <Icon name="chevron" />
              </button>
            ) : !video.isImage ? (
              <button
                type="button"
                className="card-action primary-action"
                disabled={submitting}
                onClick={() => onAnalyze(video.id)}
                title={video.status === "failed" ? "重试分析" : "分析开头"}
              >
                <span>{video.status === "failed" ? "重新分析" : "分析开头"}</span>
                <Icon name="spark" />
              </button>
            ) : (
              <span className="field-help image-badge">暂不分析图集</span>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
