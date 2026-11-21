import { Icon } from "../../../shared/icons";

interface SelectionBarProps {
  /** 选中的视频条数 */
  selectedCount: number;
  /** 当前状态Tab（'hidden' 表示已移除视图） */
  status: string;
  /** 是否正在执行提交动作 */
  submitting: boolean;
  /** 取消全选回调 */
  onClear: () => void;
  /** 恢复或移除回调 */
  onHideOrRestore: (restore: boolean) => void;
  /** 彻底删除回调 */
  onPermanentlyDelete: () => void;
  /** 提取文案回调 */
  onExtractTranscripts: () => void;
  /** 全片分析回调 */
  onAnalyzeFull: () => void;
  /** 打开加入项目弹窗 */
  onOpenAddProject: () => void;
  /** 发起开头分析回调 */
  onAnalyze: () => void;
}

/**
 * 批量选择悬浮操作栏组件 (SelectionBar)
 * 当用户勾选至少一条视频后从底部优雅浮现，提供多项批量处理动作
 */
export function SelectionBar({
  selectedCount,
  status,
  submitting,
  onClear,
  onHideOrRestore,
  onPermanentlyDelete,
  onExtractTranscripts,
  onAnalyzeFull,
  onOpenAddProject,
  onAnalyze,
}: SelectionBarProps) {
  if (selectedCount <= 0) return null;

  const isHiddenView = status === "hidden";

  return (
    <aside
      className="selection-bar"
      role="toolbar"
      aria-label="批量操作栏"
    >
      <div className="selection-info">
        <strong>已选 {selectedCount} 条视频</strong>
        <button
          type="button"
          className="text-button"
          onClick={onClear}
          aria-label="清空所有已选视频"
        >
          取消选择
        </button>
      </div>

      <p className="selection-hint">
        {isHiddenView
          ? "资料与历史仍保留在本机工作台中"
          : "已有分析的视频会自动创建新版本"}
      </p>

      <div className="selection-actions">
        {/* 恢复或移除 */}
        <button
          type="button"
          className="btn"
          disabled={submitting}
          onClick={() => onHideOrRestore(isHiddenView)}
        >
          <span>{isHiddenView ? "恢复到视频库" : "从视频库移除"}</span>
        </button>

        {/* 彻底删除（高危红框，带明确提示） */}
        <button
          type="button"
          className="btn danger"
          disabled={submitting}
          onClick={onPermanentlyDelete}
          title="彻底删除选中的视频及所有分析产物并清理本地磁盘"
        >
          <Icon name="trash" />
          <span>彻底删除</span>
        </button>

        {/* 正常状态下的高阶批量功能 */}
        {!isHiddenView && (
          <>
            <button
              type="button"
              className="btn"
              disabled={submitting}
              onClick={onExtractTranscripts}
              title="批量提取视频完整语音文案"
            >
              <Icon name="quote" />
              <span>提取文案</span>
            </button>

            <button
              type="button"
              className="btn"
              disabled={submitting}
              onClick={onAnalyzeFull}
              title="按分段节奏批量解析全片结构"
            >
              <Icon name="film" />
              <span>全片分析</span>
            </button>

            <button
              type="button"
              className="btn"
              disabled={submitting}
              onClick={onOpenAddProject}
              title="将已选素材归档到专题研究项目中"
            >
              <Icon name="agent" />
              <span>加入项目</span>
            </button>

            <button
              type="button"
              className="btn primary"
              disabled={submitting}
              onClick={onAnalyze}
            >
              <Icon name="spark" />
              <span>{submitting ? "正在创建任务……" : "分析开头"}</span>
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
