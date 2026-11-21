export type ComparisonStore =
  import("../settings/service.ts").ResolveRoleConfigStore &
    Pick<
      StoragePort,
      | "analysesForVideo"
      | "fullAnalysesForVideo"
      | "getProject"
      | "getVideo"
      | "insertComparison"
      | "latestTranscript"
      | "projectMaterials"
    >;
import type { StoragePort } from "../../../contracts/storage.ts";
import type { ComparisonReport } from "../../../contracts/types.ts";

const COMPARISON_SYSTEM = `你是短视频研究分析员。比较多条视频的已有分析，服务于用户目标。
只依据给定的分析内容，不得虚构素材中没有的ID、时间、数据或效果；产品效果只写“视频宣称……”。
区分原始转写、人工校正版与观察事实。每个重要结论关联具体视频ID与资料ID。
分析框架包含：
1. 共同结构（commonStructure）：提炼样本在开头前3秒钩子机制、内容展开与卖点转折时机、收尾方式上的爆款公约数；
2. 差异点（differences）：提取每条视频独有的表达切入点、视觉展示手段或独特风格；
3. 可迁移方法（transferableMethods）：提炼针对用户目标可模块化组合复用的创作方法（如开头抓手句式、实物展示节奏），每条关联具体 evidence（格式："视频ID:资料ID"）。
部分视频缺资料时说明覆盖了哪些、缺了哪些，允许基于成功样本给出范围受限的结论，不声称全样本完成。
输出JSON：{"commonStructure":"共同结构与公约数","differences":[{"videoId":"实际视频ID","point":"差异点"}],"transferableMethods":[{"text":"可迁移方法","evidence":["视频ID:资料ID"]}],"applicability":"对当前目标的适用条件与不足","coverage":{"included":["视频ID"],"missing":["缺资料的视频ID"]}}`;

import type { CompletionClient } from "../../../contracts/models.ts";
import type { ModelConfig } from "../../../contracts/types.ts";
export function createComparisonService(
  completion: CompletionClient,
  configForRole: (store: ComparisonStore) => ModelConfig,
) {
  async function compareProject(
    store: ComparisonStore,
    projectId: string,
    goal: string,
    videoIds?: string[],
  ): Promise<ComparisonReport> {
    const project = store.getProject(projectId);
    if (!project)
      throw Object.assign(new Error("研究项目不存在"), { status: 404 });
    const ids =
      videoIds && videoIds.length
        ? videoIds
        : store.projectMaterials(projectId).map((m) => m.videoId);
    const members = new Set(
      store.projectMaterials(projectId).map((m) => m.videoId),
    );
    if (ids.some((id) => !members.has(id)))
      throw new Error("比较素材必须属于当前研究项目。");
    if (ids.length < 2)
      throw Object.assign(new Error("比较至少需要两条素材"), { status: 400 });
    const sample = ids.map((videoId) => {
      const video = store.getVideo(videoId);
      const full = store.fullAnalysesForVideo(videoId)[0];
      const hook = store.analysesForVideo(videoId)[0];
      const transcript = store.latestTranscript(videoId);
      return {
        videoId,
        title: video?.title || "",
        authorName: video?.authorName || "",
        fullAnalysis: full
          ? {
              id: full.id,
              version: full.version,
              promptVersion: full.promptVersion,
              report: full.report,
            }
          : null,
        hookAnalysis: hook
          ? {
              id: hook.id,
              version: hook.version,
              promptVersion: hook.promptVersion,
              report: hook.report,
            }
          : null,
        transcript: transcript
          ? {
              id: transcript.id,
              version: transcript.version,
              source: transcript.source,
              timing: transcript.timing,
              text: transcript.text.slice(0, 8000),
            }
          : null,
      };
    });
    const analyzed = sample.filter((s) => s.fullAnalysis || s.hookAnalysis);
    if (!analyzed.length)
      throw Object.assign(
        new Error("素材还没有可用分析，请先完成开头或全片分析。"),
        { status: 409 },
      );
    const config = configForRole(store);
    const started = Date.now();
    const answer = await completion(
      config,
      [
        { role: "system", content: COMPARISON_SYSTEM },
        { role: "user", content: JSON.stringify({ goal, sample }) },
      ],
      3000,
    );
    const report = answer.result;
    if (!report || typeof report !== "object" || Array.isArray(report))
      throw new Error("比较模型输出格式错误。");
    const validReferences = new Set(
      sample.flatMap((s) =>
        [s.fullAnalysis, s.hookAnalysis, s.transcript]
          .filter(Boolean)
          .map((a) => `${s.videoId}:${a!.id}`),
      ),
    );
    for (const method of Array.isArray(report.transferableMethods)
      ? report.transferableMethods
      : []) {
      if (
        !Array.isArray(method.evidence) ||
        !method.evidence.length ||
        method.evidence.some(
          (ref: unknown) =>
            typeof ref !== "string" || !validReferences.has(ref),
        )
      )
        throw new Error("比较报告含不存在的来源引用，未保存。");
    }
    if (
      !Array.isArray(report.differences) ||
      report.differences.some((d: any) => !ids.includes(d.videoId))
    )
      throw new Error("比较报告差异项引用了本次比较范围外的视频。");
    report.coverage = {
      included: analyzed.map((s) => s.videoId),
      missing: sample
        .filter((s) => !s.fullAnalysis && !s.hookAnalysis)
        .map((s) => s.videoId),
    };
    return store.insertComparison(
      projectId,
      `比较：${goal.slice(0, 60)}`,
      report,
      {
        goal,
        videoIds: ids,
        versions: sample.map((s) => ({
          videoId: s.videoId,
          full: s.fullAnalysis?.version ?? null,
          hook: s.hookAnalysis?.version ?? null,
          transcript: s.transcript?.version ?? null,
        })),
      },
      Date.now() - started,
    );
  }

  return { compareProject };
}
