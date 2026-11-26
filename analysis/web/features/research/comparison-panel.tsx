import { useState } from "react";
import { date, useWorkbench } from "../../app/state";
import { api, errorText } from "../../shared/api";
import { ErrorBanner } from "../../shared/components";
import type { ComparisonReport, ProjectDetail } from "../../shared/types";

function ComparisonReportView({
  report,
  titleMap,
}: {
  report: Record<string, unknown>;
  titleMap: Map<string, string>;
}) {
  const commonStructure =
    typeof report.commonStructure === "string" ? report.commonStructure : "";
  const applicability =
    typeof report.applicability === "string" ? report.applicability : "";
  const differences = Array.isArray(report.differences)
    ? report.differences
    : [];
  const methods = Array.isArray(report.transferableMethods)
    ? report.transferableMethods
    : [];
  const coverage =
    report.coverage && typeof report.coverage === "object"
      ? (report.coverage as { included?: string[]; missing?: string[] })
      : null;

  const hasStructuredFields = Boolean(
    commonStructure ||
      applicability ||
      differences.length ||
      methods.length ||
      coverage,
  );

  if (!hasStructuredFields) {
    return (
      <div className="comparison-body">
        {Object.entries(report).map(([key, value]) => (
          <div key={key} className="comparison-field">
            <strong>{key}</strong>
            <p>
              {typeof value === "string"
                ? value
                : JSON.stringify(value, null, 1)}
            </p>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="comparison-body">
      {commonStructure && (
        <div className="comparison-field">
          <strong>共同结构与爆款公约数</strong>
          <p>{commonStructure}</p>
        </div>
      )}

      {differences.length > 0 && (
        <div className="comparison-field">
          <strong>各视频差异点</strong>
          <ul className="comparison-list">
            {differences.map((item: any, idx: number) => {
              const vid = String(item?.videoId || "");
              const label = titleMap.get(vid) || vid;
              return (
                <li key={idx}>
                  {label && <span className="subtle-tag">{label}</span>}{" "}
                  <span>{String(item?.point || JSON.stringify(item))}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {methods.length > 0 && (
        <div className="comparison-field">
          <strong>可迁移创作方法</strong>
          <ul className="comparison-list">
            {methods.map((method: any, idx: number) => (
              <li key={idx}>
                <span>{String(method?.text || JSON.stringify(method))}</span>
                {Array.isArray(method?.evidence) && method.evidence.length > 0 && (
                  <small className="comparison-evidence">
                    依据：{method.evidence.join("、")}
                  </small>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {applicability && (
        <div className="comparison-field">
          <strong>对当前目标的适用条件</strong>
          <p>{applicability}</p>
        </div>
      )}

      {coverage && (
        <div className="comparison-field">
          <strong>样本覆盖范围</strong>
          <p>
            已覆盖 {coverage.included?.length || 0} 条素材
            {coverage.missing && coverage.missing.length > 0
              ? `；以下 ${coverage.missing.length} 条尚无开头/全片分析：${coverage.missing
                  .map((id) => titleMap.get(id) || id)
                  .join("、")}`
              : "（全部已分析）"}
          </p>
        </div>
      )}
    </div>
  );
}

export function ComparisonPanel({ project }: { project: ProjectDetail }) {
  const { refresh, notify } = useWorkbench();
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const titleMap = new Map(
    project.materials.map((m) => [
      m.videoId,
      m.video?.title || m.videoId.slice(0, 8),
    ]),
  );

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
        {project.goal.trim() && (
          <button
            type="button"
            className="text-button"
            onClick={() => setGoal(project.goal.trim())}
          >
            填入项目目标
          </button>
        )}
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
          type="button"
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
      {project.comparisons.map((report, index) => (
        <details
          key={report.id}
          className="comparison-card"
          open={index === 0}
        >
          <summary>
            <strong>{report.title}</strong>
            <span className="subtle-tag">
              v{report.version} · {date(report.createdAt)}
            </span>
          </summary>
          <ComparisonReportView
            report={report.report as Record<string, unknown>}
            titleMap={titleMap}
          />
        </details>
      ))}
    </div>
  );
}
