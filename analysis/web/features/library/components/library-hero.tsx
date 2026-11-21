import { Icon } from "../../../shared/icons";
import { WindowPicker } from "../../analysis/window";

/**
 * 状态筛选项定义
 */
export interface StatusFilterItem {
  value: string;
  label: string;
  count?: number;
}

/**
 * 批次定义
 */
export interface BatchOption {
  id: string;
  label?: string;
  name?: string;
  keyword?: string;
}

interface LibraryHeroProps {
  /** 当前选中的状态标签 */
  status: string;
  /** 所有可选的状态筛选标签及对应数量 */
  filters: StatusFilterItem[];
  /** 切换状态标签的回调 */
  onStatusChange: (status: string) => void;

  /** 当前开头分析窗口秒数 */
  windowSeconds: number;
  /** 修改分析秒数的回调 */
  onWindowSecondsChange: (seconds: number) => void;

  /** 搜索输入框受控值 */
  searchValue: string;
  /** 搜索输入改变的回调 */
  onSearchChange: (value: string) => void;

  /** 当前选中的采集批次 */
  batch: string;
  /** 可选的采集批次列表 */
  collectionBatches: BatchOption[];
  /** 切换采集批次的回调 */
  onBatchChange: (batch: string) => void;

  /** 当前选中的排序方式 */
  sort: string;
  /** 切换排序方式的回调 */
  onSortChange: (sort: string) => void;

  /** 当前页可分析视频是否已全部选中 */
  allChecked: boolean;
  /** 当前页是否存在可选择的视频 */
  hasEligibleVideos: boolean;
  /** 全选/取消全选的回调 */
  onToggleSelectAll: (checked: boolean) => void;
}

/**
 * 视频库核心控制区 (LibraryHero)
 * 整合状态选项卡、分析时长调节以及搜索筛选组合工具栏
 */
export function LibraryHero({
  status,
  filters,
  onStatusChange,
  windowSeconds,
  onWindowSecondsChange,
  searchValue,
  onSearchChange,
  batch,
  collectionBatches,
  onBatchChange,
  sort,
  onSortChange,
  allChecked,
  hasEligibleVideos,
  onToggleSelectAll,
}: LibraryHeroProps) {
  return (
    <section className="library-hero-section" aria-label="视频库筛选与控制区">
      {/* 状态分类切换条 */}
      <div className="toolbar">
        <nav className="status-tabs" aria-label="按分析状态筛选">
          {filters.map((filter) => {
            const isActive = status === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                className={`status-tab ${isActive ? "active" : ""}`}
                aria-pressed={isActive}
                onClick={() => onStatusChange(filter.value)}
              >
                <span className="tab-label">{filter.label}</span>
                {filter.count !== undefined && (
                  <span className="tab-number" aria-label={`${filter.count}条视频`}>
                    {filter.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 分析开头窗口时长微调 */}
      <div className="hero-window-wrapper">
        <WindowPicker value={windowSeconds} onChange={onWindowSecondsChange} />
      </div>

      {/* 搜索与过滤工具栏 */}
      <div className="filters">
        {/* 关键字搜索框 */}
        <label className="search-box">
          <Icon name="search" />
          <input
            type="search"
            placeholder="搜索视频标题或作者"
            aria-label="搜索视频标题或作者"
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </label>

        {/* 批次下拉筛选 */}
        <select
          className="select-input"
          aria-label="采集批次筛选"
          value={batch}
          onChange={(event) => onBatchChange(event.target.value)}
        >
          <option value="all">全部采集批次</option>
          {collectionBatches.map((item) => (
            <option value={item.id} key={item.id}>
              {item.label || item.name || item.keyword || item.id}
            </option>
          ))}
        </select>

        {/* 排序方式下拉 */}
        <select
          className="select-input"
          aria-label="视频排序方式"
          value={sort}
          onChange={(event) => onSortChange(event.target.value)}
        >
          <option value="newest">最近采集</option>
          <option value="likes">点赞最多</option>
          <option value="oldest">最早采集</option>
        </select>

        <span className="filter-spacer" />

        {/* 全选当前页复选框 */}
        <label
          className={`select-all ${!hasEligibleVideos ? "disabled" : ""}`}
          title={hasEligibleVideos ? "全选当前页可分析的视频" : "当前页没有可勾选的视频"}
        >
          <input
            type="checkbox"
            checked={allChecked}
            disabled={!hasEligibleVideos}
            aria-label="选择当前页可分析的视频"
            onChange={(event) => onToggleSelectAll(event.target.checked)}
          />
          <span>全选本页</span>
        </label>
      </div>
    </section>
  );
}
