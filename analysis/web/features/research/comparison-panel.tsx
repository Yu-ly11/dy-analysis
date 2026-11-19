import { useState } from "react";
import { date, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner } from "../../shared/components";
import type { ComparisonReport, ProjectDetail } from "../../shared/types";
export function ComparisonPanel({ project }: { project: ProjectDetail }) {
  const { refresh, notify } = useWorkbench();
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function compare() {
    setBusy(true);
    setError("");
    try {
      const result = await api<ComparisonReport>(
        `/api/projects/${encodeURIComponent(project.id)}/compare`,
        { method: "POST", body: JSON.stringify({ goal: goal.trim() }) },
      );
      setGoal("");
      refresh();
      notify(`比较报告 v${result.version} 已生成。`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>多视频比较</h2>
      </div>
      <ErrorBanner error={error} />
      <div className="compare-form">
        <input
          value={goal}
          maxLength={2000}
          placeholder="比较目标，例如：比较这些视频如何介绍美妆工具"
          onChange={(event) => setGoal(event.target.value)}
        />
        <button
          className="btn primary"
          disabled={busy || !goal.trim() || project.materials.length < 2}
          onClick={() => void compare()}
        >
          {busy ? "比较中……" : "生成比较报告"}
        </button>
        {project.materials.length < 2 && (
          <p className="field-help">
            至少需要两条素材；部分视频缺资料时报告会说明覆盖范围。
          </p>
        )}
      </div>
      {project.comparisons.map((report) => (
        <details key={report.id} className="comparison-card">
          <summary>
            <strong>{report.title}</strong>
            <span className="subtle-tag">
              v{report.version} · {date(report.createdAt)}
            </span>
          </summary>
          <div className="comparison-body">
            {Object.entries(report.report as Record<string, unknown>).map(
              ([key, value]) => (
                <div key={key} className="comparison-field">
                  <strong>{key}</strong>
                  <p>
                    {typeof value === "string"
                      ? value
                      : JSON.stringify(value, null, 1)}
                  </p>
                </div>
              ),
            )}
          </div>
        </details>
      ))}
    </div>
  );
}
