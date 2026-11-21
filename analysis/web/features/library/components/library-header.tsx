import { date } from "../../../app/state";
import { Icon } from "../../../shared/icons";

/**
 * 视频库头部组件 (LibraryHeader)
 * 展示页面主标题、副说明文字，以及采集插件同步状态与快速连接入口
 */
interface LibraryHeaderProps {
  /** 最近一次与采集插件同步的时间戳（毫秒） */
  lastSync: number;
  /** 点击“插件连接”按钮的回调 */
  onConnect: () => void;
}

export function LibraryHeader({ lastSync, onConnect }: LibraryHeaderProps) {
  return (
    <header className="page-heading">
      <div className="heading-content">
        <h1>视频库</h1>
        <p className="page-description">
          选择采集素材，深度解析视频开头的表达节奏与钩子机制。
        </p>
      </div>

      <div className="heading-actions">
        {/* 同步状态指示器 */}
        <span
          className={`sync-status ${lastSync ? "synced" : "muted"}`}
          title={lastSync ? `最近同步时间：${date(lastSync)}` : "尚未连接采集插件"}
        >
          <Icon name={lastSync ? "check" : "plug"} />
          <span>{lastSync ? `最近同步 ${date(lastSync)}` : "尚未连接采集插件"}</span>
        </span>

        {/* 插件连接设置按钮 */}
        <button
          type="button"
          className="btn"
          onClick={onConnect}
          aria-label="打开采集插件连接设置"
        >
          <Icon name="plug" />
          <span>插件连接</span>
        </button>
      </div>
    </header>
  );
}
