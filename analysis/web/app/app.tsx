import { useEffect } from "react";

import { FullDetail } from "../features/analysis/full-page";
import { Detail } from "../features/analysis/hook-page";
import { Results, Tasks } from "../features/jobs/tasks-page";
import { Library } from "../features/library/library-page";
import {
  ProjectDetailPage,
  Projects,
} from "../features/research/projects-page";
import { Evaluation } from "../features/settings/evaluation-page";
import { Settings } from "../features/settings/settings-page";
import { TranscriptDetail } from "../features/transcripts/transcript-page";
import { Shell } from "../shared/components";
import { go, useRoute } from "./state";

function decode(value?: string) {
  try {
    return decodeURIComponent(value || "");
  } catch {
    return "";
  }
}
const titles: Record<string, string> = {
  library: "视频库",
  tasks: "分析任务",
  detail: "开头分析",
  full: "全片分析",
  transcript: "文案详情",
  projects: "研究项目",
  project: "研究项目",
  evaluation: "评测",
  settings: "设置",
  results: "批次结果",
};
export function App() {
  const route = useRoute();
  const [page, first, second] = route.split("/");
  useEffect(() => {
    document.title = `${titles[page] || "视频库"} · 抖音分析助手`;
  }, [page]);
  const active =
    page === "settings"
      ? "settings"
      : page === "projects" || page === "project"
        ? "projects"
        : page === "evaluation"
          ? "evaluation"
          : ["tasks", "results"].includes(page)
            ? "tasks"
            : "library";
  return (
    <Shell active={active}>
      {page === "settings" ? (
        <Settings key={first} tab={first || "model"} />
      ) : page === "tasks" ? (
        <Tasks focusBatch={decode(first)} />
      ) : page === "results" && first ? (
        <Results key={first} batchId={decode(first)} />
      ) : page === "detail" && first ? (
        <Detail
          key={`${first}/${second || ""}`}
          videoId={decode(first)}
          initialAnalysisId={second ? decode(second) : undefined}
        />
      ) : page === "full" && first ? (
        <FullDetail
          key={`${first}/${second || ""}`}
          videoId={decode(first)}
          initialAnalysisId={second ? decode(second) : undefined}
        />
      ) : page === "transcript" && first ? (
        <TranscriptDetail
          key={`${first}/${second || ""}`}
          videoId={decode(first)}
          initialVersionId={second ? decode(second) : undefined}
        />
      ) : page === "projects" ? (
        <Projects />
      ) : page === "project" && first ? (
        <ProjectDetailPage key={first} projectId={decode(first)} />
      ) : page === "evaluation" ? (
        <Evaluation />
      ) : page === "library" || !page ? (
        <Library />
      ) : (
        <div className="empty">
          <h2>找不到这个页面</h2>
          <button className="btn" onClick={() => go("library")}>
            返回视频库
          </button>
        </div>
      )}
    </Shell>
  );
}
