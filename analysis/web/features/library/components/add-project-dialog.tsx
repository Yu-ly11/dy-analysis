import { ErrorBanner } from "../../../shared/components";
import { Icon } from "../../../shared/icons";

interface ProjectOption {
  id: string;
  title: string;
}

interface AddProjectDialogProps {
  /** 弹窗是否开启 */
  open: boolean;
  /** 已选择的视频数量 */
  selectedCount: number;
  /** 所有可用的项目列表 */
  projects: ProjectOption[];
  /** 当前选中的项目 ID */
  projectId: string;
  /** 提交错误信息 */
  projectsError?: string;
  /** 提交中状态 */
  submitting: boolean;
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 选择项目回调 */
  onSelectProject: (id: string) => void;
  /** 提交加入回调 */
  onSubmit: () => void;
}

/**
 * 加入研究项目弹窗 (AddProjectDialog)
 * 允许用户将批量选中的素材归类到指定的研究项目中进行深度比对与脚本创作
 */
export function AddProjectDialog({
  open,
  selectedCount,
  projects,
  projectId,
  projectsError,
  submitting,
  onClose,
  onSelectProject,
  onSubmit,
}: AddProjectDialogProps) {
  if (!open) return null;

  return (
    <dialog
      open
      className="dialog"
      onCancel={onClose}
      aria-labelledby="add-project-dialog-title"
    >
      <div className="dialog-head">
        <h2 id="add-project-dialog-title">加入研究项目</h2>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="关闭对话框"
        >
          <Icon name="close" />
        </button>
      </div>

      <p className="field-help">
        同一视频可以关联到多个项目，每个项目将独立维护研究目标、多轮对话与脚本创作成果。
      </p>

      {projectsError && <ErrorBanner error={projectsError} />}

      <div className="form-field">
        <select
          className="select-input full-width"
          value={projectId}
          aria-label="选择目标研究项目"
          onChange={(event) => onSelectProject(event.target.value)}
        >
          <option value="">请选择目标研究项目</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.title}
            </option>
          ))}
        </select>
      </div>

      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          onClick={onClose}
          disabled={submitting}
        >
          取消
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={submitting || !projectId}
          onClick={onSubmit}
        >
          <span>{submitting ? "正在加入…" : `加入 ${selectedCount} 条素材`}</span>
        </button>
      </div>
    </dialog>
  );
}
