import { ErrorBanner } from "../../../shared/components";
import { Icon } from "../../../shared/icons";

export type AddProjectMode = "existing" | "create";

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
  /** 当前弹窗模式：选择已有项目 / 新建项目并加入 */
  mode: AddProjectMode;
  /** 当前选中的项目 ID */
  projectId: string;
  /** 新建项目标题 */
  newTitle: string;
  /** 新建项目研究目标 */
  newGoal: string;
  /** 提交错误信息 */
  projectsError?: string;
  /** 提交中状态 */
  submitting: boolean;
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 切换模式回调 */
  onModeChange: (mode: AddProjectMode) => void;
  /** 选择项目回调 */
  onSelectProject: (id: string) => void;
  /** 修改新建项目标题 */
  onNewTitleChange: (title: string) => void;
  /** 修改新建项目研究目标 */
  onNewGoalChange: (goal: string) => void;
  /** 提交加入回调 */
  onSubmit: () => void;
}

/**
 * 加入研究项目弹窗 (AddProjectDialog)
 * 允许用户将批量选中的素材归类到已有研究项目，或直接新建项目并一步加入
 */
export function AddProjectDialog({
  open,
  selectedCount,
  projects,
  mode,
  projectId,
  newTitle,
  newGoal,
  projectsError,
  submitting,
  onClose,
  onModeChange,
  onSelectProject,
  onNewTitleChange,
  onNewGoalChange,
  onSubmit,
}: AddProjectDialogProps) {
  if (!open) return null;

  const hasProjects = projects.length > 0;
  const activeMode: AddProjectMode = hasProjects ? mode : "create";
  const canSubmit =
    activeMode === "create" ? Boolean(newTitle.trim()) : Boolean(projectId);

  const submitLabel =
    activeMode === "create"
      ? submitting
        ? "正在创建并加入…"
        : `创建并加入 ${selectedCount} 条素材`
      : submitting
        ? "正在加入…"
        : `加入 ${selectedCount} 条素材`;

  return (
    <dialog
      open
      className="dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting) onClose();
      }}
      aria-labelledby="add-project-dialog-title"
    >
      <div className="dialog-head">
        <h2 id="add-project-dialog-title">加入研究项目</h2>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          disabled={submitting}
          aria-label="关闭对话框"
        >
          <Icon name="close" />
        </button>
      </div>

      <p className="field-help">
        同一视频可以关联到多个项目，每个项目将独立维护研究目标、多轮对话与脚本创作成果。
      </p>

      <div
        className="dialog-mode-switch"
        role="tablist"
        aria-label="选择加入方式"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeMode === "existing"}
          className={`dialog-mode-tab ${activeMode === "existing" ? "active" : ""}`}
          disabled={!hasProjects || submitting}
          onClick={() => onModeChange("existing")}
        >
          {hasProjects ? `加入已有项目 (${projects.length})` : "暂无已有项目"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeMode === "create"}
          className={`dialog-mode-tab ${activeMode === "create" ? "active" : ""}`}
          disabled={submitting}
          onClick={() => onModeChange("create")}
        >
          + 新建项目并加入
        </button>
      </div>

      {projectsError && <ErrorBanner error={projectsError} />}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !submitting) onSubmit();
        }}
      >
        {activeMode === "existing" ? (
          <div className="form-field">
            <span>目标研究项目</span>
            <select
              className="select-input full-width"
              value={projectId}
              aria-label="选择目标研究项目"
              disabled={submitting}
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
        ) : (
          <>
            {!hasProjects && (
              <p className="dialog-mode-note">
                当前还没有研究项目，填写标题即可直接创建并将这 {selectedCount}{" "}
                条素材加入其中。
              </p>
            )}
            <label className="form-field">
              <span>项目标题</span>
              <input
                value={newTitle}
                maxLength={200}
                autoFocus
                disabled={submitting}
                placeholder="例如：美妆工具口播研究"
                onChange={(event) => onNewTitleChange(event.target.value)}
              />
            </label>
            <label className="form-field">
              <span>研究目标（可选）</span>
              <textarea
                className="dialog-textarea"
                value={newGoal}
                maxLength={4000}
                rows={3}
                disabled={submitting}
                placeholder="例如：比较这些视频如何介绍美妆工具，并帮我做一条面向新手的口播脚本。"
                onChange={(event) => onNewGoalChange(event.target.value)}
              />
            </label>
          </>
        )}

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
            type="submit"
            className="btn primary"
            disabled={submitting || !canSubmit}
          >
            <span>{submitLabel}</span>
          </button>
        </div>
      </form>
    </dialog>
  );
}
