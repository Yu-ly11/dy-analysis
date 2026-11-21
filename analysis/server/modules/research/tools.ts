import type { JsonObject } from "../../../contracts/types.ts";
import type { createScriptService } from "../creation/script.ts";
import { normalizeScript } from "../creation/script.ts";
import type { createComparisonService } from "./comparison.ts";
import { projectContext } from "./context.ts";
import type { ResearchStore } from "./ports.ts";
import { waitForJobs } from "./task-waiter.ts";
type ToolOutcome = {
  output: JsonObject;
  waitingFor?: {
    type: "proposal";
    proposalType: "brief" | "outline";
    proposalId: string;
  };
};

export type ResearchToolDependencies = {
  submitAnalysis: (
    store: ResearchStore,
    body: Record<string, any>,
  ) => { batchId: string; jobIds: string[] };
  submitTranscription: (
    store: ResearchStore,
    body: Record<string, any>,
  ) => { batchId: string; jobIds: string[] };
  rewriteScript: ReturnType<typeof createScriptService>["rewriteScript"];
  compareProject: ReturnType<typeof createComparisonService>["compareProject"];
};
export function createResearchTools(deps: ResearchToolDependencies) {
  const { rewriteScript, compareProject, submitAnalysis, submitTranscription } =
    deps;
  async function runTool(
    store: ResearchStore,
    runId: string,
    tool: string,
    args: any,
    stop: () => boolean,
    sleep: (ms: number) => Promise<void>,
  ): Promise<ToolOutcome> {
    const run = store.getRun(runId)!;
    const projectId = run.projectId;
    switch (tool) {
      case "listProjectMaterials":
        return { output: { context: projectContext(store, projectId) } };
      case "getVideoArtifacts": {
        if (typeof args.videoId !== "string" || !args.videoId)
          throw new Error("getVideoArtifacts 需要 videoId");
        const video = store.getVideo(args.videoId);
        if (!video) throw new Error(`视频不存在：${args.videoId}`);
        if (
          !store
            .projectMaterials(projectId)
            .some((m) => m.videoId === args.videoId)
        )
          throw new Error("请先把视频加入当前项目。");
        return {
          output: {
            videoId: video.id,
            title: video.title,
            transcripts: store.transcriptsForVideo(video.id).slice(0, 1),
            hookAnalyses: store
              .analysesForVideo(video.id)
              .slice(0, 1)
              .map((a) => ({ id: a.id, version: a.version, report: a.report })),
            fullAnalyses: store
              .fullAnalysesForVideo(video.id)
              .slice(0, 1)
              .map((a) => ({
                id: a.id,
                version: a.version,
                transcriptVersionId: a.transcriptVersionId,
                report: a.report,
              })),
          },
        };
      }
      case "requestTranscription": {
        if (
          !Array.isArray(args.videoIds) ||
          !args.videoIds.length ||
          args.videoIds.length > 10
        )
          throw new Error("requestTranscription 需要1–10条 videoIds");
        if (
          args.videoIds.some(
            (id: string) =>
              !store.projectMaterials(projectId).some((m) => m.videoId === id),
          )
        )
          throw new Error("请先把视频加入当前项目。");
        const available = args.videoIds.map((id: string) =>
          store.latestTranscript(id),
        );
        if (available.every(Boolean))
          return { output: { reused: true, transcripts: available } };
        const created = submitTranscription(store, {
          videoIds: args.videoIds.slice(0, 10),
        });
        return {
          output: {
            batchId: created.batchId,
            jobIds: created.jobIds,
            mode: "transcript",
          },
        };
      }
      case "requestVideoAnalysis": {
        if (
          !Array.isArray(args.videoIds) ||
          !args.videoIds.length ||
          args.videoIds.length > 10
        )
          throw new Error("requestVideoAnalysis 需要1–10条 videoIds");
        if (
          args.videoIds.some(
            (id: string) =>
              !store.projectMaterials(projectId).some((m) => m.videoId === id),
          )
        )
          throw new Error("请先把视频加入当前项目。");
        const mode = args.mode === "full" ? "full" : "hook";
        const existing = args.videoIds.map((id: string) =>
          mode === "full"
            ? store
                .fullAnalysesForVideo(id)
                .find(
                  (a) =>
                    a.transcriptVersionId === store.latestTranscript(id)?.id,
                )
            : store
                .analysesForVideo(id)
                .find(
                  (a) =>
                    (a.artifacts.windowSeconds ?? 3) ===
                    (args.windowSeconds || 5),
                ),
        );
        if (existing.every(Boolean))
          return {
            output: {
              reused: true,
              analyses: existing.map((a: any) => ({
                id: a.id,
                videoId: a.videoId,
                report: a.report,
              })),
            },
          };
        const windowSeconds =
          mode === "hook"
            ? Number.isInteger(args.windowSeconds) &&
              args.windowSeconds >= 1 &&
              args.windowSeconds <= 30
              ? args.windowSeconds
              : 5
            : 5;
        const created = submitAnalysis(store, {
          videoIds: args.videoIds.slice(0, 10),
          windowSeconds,
          mode,
        });
        return {
          output: { batchId: created.batchId, jobIds: created.jobIds, mode },
        };
      }
      case "getTaskStatus": {
        if (
          !Array.isArray(args.jobIds) ||
          !args.jobIds.length ||
          args.jobIds.length > 20
        )
          throw new Error("getTaskStatus 需要1–20条 jobIds");
        const results = await waitForJobs(
          store,
          args.jobIds.slice(0, 20),
          stop,
          sleep,
        );
        const failed = results
          .filter((r) => r.status === "failed")
          .map((r) => ({ jobId: r.jobId, error: r.error }));
        return {
          output: {
            results: results.map((r) => ({
              jobId: r.jobId,
              status: r.status,
              mode: r.mode,
              transcriptVersionId: r.artifacts?.transcriptVersionId || null,
            })),
            failed,
          },
        };
      }
      case "compareProjectVideos": {
        const saved = await compareProject(
          store,
          projectId,
          String(args.goal || ""),
          args.videoIds,
        );
        return {
          output: {
            comparisonId: saved.id,
            version: saved.version,
            report: saved.report,
          },
        };
      }
      case "proposeCreativeBrief": {
        const content = args.content;
        if (!content || typeof content !== "object" || Array.isArray(content))
          throw new Error("proposeCreativeBrief 需要 brief 内容对象");
        const brief = store.insertBrief(projectId, content, "proposed");
        return {
          output: {
            briefId: brief.id,
            version: brief.version,
            content: brief.content,
          },
          waitingFor: {
            type: "proposal",
            proposalType: "brief",
            proposalId: brief.id,
          },
        };
      }
      case "proposeOutline": {
        const content = args.content;
        if (!content || typeof content !== "object" || Array.isArray(content))
          throw new Error("proposeOutline 需要 outline 内容对象");
        const brief = store
          .briefsForProject(projectId)
          .find(
            (b) =>
              b.status === "confirmed" &&
              (!args.briefId || b.id === args.briefId),
          );
        if (!brief) throw new Error("请先确认当前创作要求，再提出结构。");
        const briefId = brief.id;
        const outline = store.insertOutline(
          projectId,
          briefId,
          content,
          "proposed",
        );
        return {
          output: {
            outlineId: outline.id,
            version: outline.version,
            content: outline.content,
          },
          waitingFor: {
            type: "proposal",
            proposalType: "outline",
            proposalId: outline.id,
          },
        };
      }
      case "generateScriptDraft": {
        const content = args.content;
        if (!content || typeof content !== "object" || Array.isArray(content))
          throw new Error("generateScriptDraft 需要分镜内容对象");
        const briefs = store.briefsForProject(projectId);
        const outlines = store.outlinesForProject(projectId);
        const confirmedBrief = briefs.find((b) => b.status === "confirmed");
        const confirmedOutline = outlines.find((o) => o.status === "confirmed");
        if (
          !confirmedBrief ||
          !confirmedOutline ||
          confirmedOutline.briefId !== confirmedBrief.id
        )
          throw new Error(
            "还没有已确认的创作要求或结构，请先等待并提示用户在界面确认已起草的 brief/outline 提案。",
          );
        const script = store.insertScriptVersion(
          projectId,
          normalizeScript(content),
          "agent",
          confirmedBrief?.id ?? null,
          confirmedOutline?.id ?? null,
        );
        return {
          output: {
            scriptId: script.id,
            version: script.version,
            content: script.content,
          },
        };
      }
      case "proposeScriptPatch": {
        const baseVersionId =
          typeof args.baseVersionId === "string" && args.baseVersionId
            ? args.baseVersionId
            : "";
        const sceneIds = Array.isArray(args.sceneIds)
          ? args.sceneIds.map(String).slice(0, 100)
          : [];
        const patch =
          typeof args.patch === "string" ? args.patch.slice(0, 6000) : "";
        if (!baseVersionId || !sceneIds.length || !patch)
          throw new Error(
            "proposeScriptPatch 需要 baseVersionId、sceneIds 与 patch",
          );
        const base = store.getScriptVersion(baseVersionId);
        if (!base || base.projectId !== projectId)
          throw new Error("脚本版本不存在或不属于当前项目。");
        const versions = store.scriptVersionsForProject(projectId);
        const latest = versions[0];
        if (latest && latest.id !== baseVersionId)
          throw new Error(
            `脚本已被编辑（最新版本${latest.version}），请基于最新版本重新比较后提出修改。`,
          );
        const script = await rewriteScript(
          store,
          baseVersionId,
          sceneIds,
          patch,
        );
        return {
          output: {
            scriptId: script.id,
            version: script.version,
            baseVersionId,
            sceneIds,
            patchPreview: patch.slice(0, 300),
          },
        };
      }
      default:
        throw new Error(`未知工具：${tool}`);
    }
  }

  return { runTool };
}
