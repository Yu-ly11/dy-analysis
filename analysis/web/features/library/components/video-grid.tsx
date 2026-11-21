import { go } from "../../../app/state";
import { Empty, ImportActions, Loading } from "../../../shared/components";
import { Icon } from "../../../shared/icons";
import type { Video } from "../../../shared/types";
import type { BatchOption } from "./library-hero";
import { VideoCard } from "./video-card";

interface VideoGridProps {
  /** 是否正在加载中 */
  loading: boolean;
  /** 是否已加载到数据结构 */
  hasData: boolean;
  /** 视频列表项 */
  items: Video[];
  /** 工作台视频总数，用来区分是无全局数据还是搜索无结果 */
  videoCount?: number;
  /** 已选中的视频 ID 集合 */
  selected: Set<string>;
  /** 采集批次选项 */
  collectionBatches: BatchOption[];
  /** 提交中禁用状态 */
  submitting: boolean;
  /** 勾选切换 */
  onToggle: (id: string) => void;
  /** 预览视频 */
  onPreview: (video: Video) => void;
  /** 发起分析 */
  onAnalyze: (id: string) => void;
  /** 仿写分镜脚本 */
  onRemix?: (video: Video) => void;
  /** 清除所有筛选条件 */
  onClearFilters: () => void;
  /** 刷新数据回调（导入后） */
  onRefresh: () => void;
}

/**
 * 视频列表/栅格组件 (VideoGrid)
 * 承载加载中状态、空状态（搜索无果/无素材初始态）以及视频卡片响应式栅格
 */
export function VideoGrid({
  loading,
  hasData,
  items,
  videoCount,
  selected,
  collectionBatches,
  submitting,
  onToggle,
  onPreview,
  onAnalyze,
  onRemix,
  onClearFilters,
  onRefresh,
}: VideoGridProps) {
  // 初始加载且没有历史缓存数据时显示 Loading 骨架态
  if (loading && !hasData) {
    return <Loading text="正在读取本地视频素材库……" />;
  }

  // 列表为空处理
  if (!items.length) {
    const isFilteredEmpty = Boolean(videoCount && videoCount > 0);

    return (
      <Empty
        title={isFilteredEmpty ? "没有符合条件的视频" : "先把第一条素材带进来"}
        icon={isFilteredEmpty ? "search" : "library"}
      >
        {isFilteredEmpty ? (
          <div className="empty-filter-state">
            <p>试试调整关键字、更换作者或切换采集批次。</p>
            <button
              type="button"
              className="btn"
              onClick={onClearFilters}
            >
              清除所有筛选
            </button>
          </div>
        ) : (
          <div className="empty-init-state">
            <p>
              连接抖音采集插件，历史与新增收藏会自动同步。
              <br />
              也可以导入插件导出的 JSON 数据，或直接上传本地视频。
            </p>
            <div className="empty-actions">
              <button
                type="button"
                className="btn primary"
                onClick={() => go("settings/connection")}
              >
                <Icon name="plug" />
                <span>连接采集插件</span>
              </button>
              <ImportActions onDone={onRefresh} />
            </div>
          </div>
        )}
      </Empty>
    );
  }

  // 视频卡片栅格布局
  return (
    <div className="video-grid" role="region" aria-label="视频素材列表">
      {items.map((video) => (
        <VideoCard
          key={video.id}
          video={video}
          isSelected={selected.has(video.id)}
          collectionBatches={collectionBatches}
          submitting={submitting}
          onToggle={onToggle}
          onPreview={onPreview}
          onAnalyze={onAnalyze}
          onRemix={onRemix}
        />
      ))}
    </div>
  );
}
