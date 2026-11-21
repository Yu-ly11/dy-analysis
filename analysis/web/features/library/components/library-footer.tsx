import { ImportActions } from "../../../shared/components";
import type { Page, Video } from "../../../shared/types";

interface LibraryFooterProps {
  /** 当前分页数据对象 */
  data?: Page<Video>;
  /** 当前页码 */
  page: number;
  /** 切换页码的回调 */
  onPageChange: (newPage: number) => void;
  /** 当前是否有列表数据项 */
  hasItems: boolean;
  /** 导入完成的回调 */
  onImportDone: () => void;
}

/**
 * 视频库底栏组件 (LibraryFooter)
 * 包含分页控制器、总数概览以及底部备用导入操作区
 */
export function LibraryFooter({
  data,
  page,
  onPageChange,
  hasItems,
  onImportDone,
}: LibraryFooterProps) {
  const totalPages = data && data.limit ? Math.ceil(data.total / data.limit) : 1;
  const showPagination = Boolean(data && data.total > data.limit);

  return (
    <footer className="library-footer-container">
      {/* 分页与统计栏 */}
      <div className="gallery-footer">
        <span className="footer-summary">
          {data
            ? `共 ${data.total} 条视频，当前第 ${data.page} 页`
            : "数据全部保存在本机工作台"}
        </span>

        {showPagination && (
          <nav className="pagination" aria-label="视频列表分页">
            <button
              type="button"
              className="btn small"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
              aria-label="跳转至上一页"
            >
              上一页
            </button>
            <span className="pagination-info" aria-current="page">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              className="btn small"
              disabled={Boolean(data && page * data.limit >= data.total)}
              onClick={() => onPageChange(page + 1)}
              aria-label="跳转至下一页"
            >
              下一页
            </button>
          </nav>
        )}
      </div>

      {/* 底部快速导入区（仅在有列表内容时呈现，避免空状态下重复） */}
      {hasItems && (
        <section className="library-import" aria-label="快捷导入操作">
          <ImportActions onDone={onImportDone} />
          <p className="field-help">
            提示：仅保存采集记录与元数据；发起分析时才会获取对应视频文件以节省本地空间。
          </p>
        </section>
      )}
    </footer>
  );
}
