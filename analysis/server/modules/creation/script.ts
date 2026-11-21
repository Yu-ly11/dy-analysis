export type CreationStore =
  import("../settings/service.ts").ResolveRoleConfigStore &
    Pick<
      StoragePort,
      | "getBrief"
      | "getScriptVersion"
      | "insertScriptVersion"
      | "scriptVersionsForProject"
      | "getVideo"
      | "analysesForVideo"
      | "fullAnalysesForVideo"
      | "transcriptsForVideo"
    >;

export type VideoScriptStore =
  import("../settings/service.ts").ResolveRoleConfigStore &
    Pick<
      StoragePort,
      | "getVideo"
      | "analysesForVideo"
      | "fullAnalysesForVideo"
      | "transcriptsForVideo"
      | "saveVideoScript"
      | "scriptsForVideo"
      | "deleteVideoScript"
    >;
import type { StoragePort } from "../../../contracts/storage.ts";

export function normalizeScript(content: any) {
  const scenes = content?.scenes ?? content?.分镜;
  if (!Array.isArray(scenes) || !scenes.length || scenes.length > 100)
    throw new Error("脚本需要1–100个有效分镜。");
  const used = new Set<string>();
  const { 分镜: _legacyScenes, ...canonical } = content;
  return {
    ...canonical,
    scenes: scenes.map((scene: any, index: number) => {
      if (!scene || typeof scene !== "object")
        throw new Error("分镜格式错误。");
      const id = String(scene.id || `s${index + 1}`);
      if (used.has(id)) throw new Error("分镜ID重复。");
      used.add(id);
      for (const field of ["画面", "台词", "字幕", "素材需求"])
        if (scene[field] !== undefined && typeof scene[field] !== "string")
          throw new Error(`分镜${field}必须为文字。`);
      if (!scene.画面 && !scene.台词)
        throw new Error("分镜至少需要画面或台词。");
      return { ...scene, id };
    }),
  };
}

import type { CompletionClient } from "../../../contracts/models.ts";
import type { ModelConfig } from "../../../contracts/types.ts";
export function createScriptService(
  completion: CompletionClient,
  configForRole: (
    store: import("../settings/service.ts").ResolveRoleConfigStore,
  ) => ModelConfig,
) {
  async function rewriteScript(
    store: CreationStore,
    baseId: string,
    ids: string[],
    instruction: string,
    signal?: AbortSignal,
  ) {
    const base = store.getScriptVersion(baseId);
    if (!base) throw new Error("脚本不存在。");
    const ensureLatest = () => {
      if (store.scriptVersionsForProject(base.projectId)[0]?.id !== baseId)
        throw Object.assign(new Error("脚本已更新，请基于最新版本修改。"), {
          status: 409,
        });
    };
    ensureLatest();
    const original = normalizeScript(base.content);
    const selected = original.scenes.filter((s: any) => ids.includes(s.id));
    if (!ids.length || selected.length !== new Set(ids).size)
      throw new Error("请选择实际存在的分镜。");
    const config = configForRole(store);
    const answer = await completion(
      config,
      [
        {
          role: "system",
          content:
            '你是脚本局部编辑器。仅改写指定分镜的画面、台词、字幕、素材需求，保留ID。不要编造产品效果、经历、数据；缺失事实标待确认。只返回JSON {"scenes":[{"id":"原ID","画面":"...","台词":"...","字幕":"...","素材需求":"..."}]}。不能增加或删除分镜。',
        },
        {
          role: "user",
          content: JSON.stringify({
            instruction,
            selected,
            brief: base.briefId ? store.getBrief(base.briefId)?.content : null,
          }),
        },
      ],
      3000,
      signal,
    );
    const revised = normalizeScript(answer.result);
    if (
      revised.scenes.length !== selected.length ||
      revised.scenes.some((s: any) => !ids.includes(s.id))
    )
      throw new Error("改写越过选中分镜范围，未保存。");
    ensureLatest();
    const content = {
      ...original,
      scenes: original.scenes.map((s: any) => {
        const replacement = revised.scenes.find((r: any) => r.id === s.id);
        if (!replacement) return s;
        return {
          ...s,
          ...Object.fromEntries(
            ["画面", "台词", "字幕", "素材需求"]
              .filter((field) => replacement[field] !== undefined)
              .map((field) => [field, replacement[field]]),
          ),
        };
      }),
      lastPatch: { baseVersionId: baseId, sceneIds: ids, instruction },
    };
    return store.insertScriptVersion(
      base.projectId,
      content,
      "patch",
      base.briefId,
      base.outlineId,
    );
  }

  async function remixVideoScript(
    store: VideoScriptStore,
    videoId: string,
    options: {
      topic: string;
      sellingPoints?: string;
      tone?: string;
      targetAudience?: string;
    },
    signal?: AbortSignal,
  ) {
    const video = store.getVideo(videoId);
    if (!video) throw new Error("对标视频不存在。");
    if (!options.topic || !options.topic.trim()) {
      throw new Error("请填写本次仿写的目标主题或产品。");
    }

    const hookAnalyses = store.analysesForVideo(videoId);
    const fullAnalyses = store.fullAnalysesForVideo(videoId);
    const transcripts = store.transcriptsForVideo(videoId);

    const latestHook = hookAnalyses[0];
    const latestFull = fullAnalyses[0];
    const latestTranscript = transcripts[0];

    const sourceContext = {
      title: video.title || "未知标题",
      author: video.authorName || "未知作者",
      durationSec: video.durationMs ? Math.round(video.durationMs / 1000) : 60,
      hookReport: latestHook ? latestHook.report : null,
      fullAnalysisReport: latestFull ? latestFull.report : null,
      transcriptSnippet: latestTranscript?.text
        ? latestTranscript.text.slice(0, 1500)
        : null,
    };

    const systemPrompt = `你是一位拥有千万级爆款操盘经验的短视频主编兼分镜导演。
你的任务是：深度解构原对标爆款视频的【黄金前3秒钩子模式】与【爆款叙事节奏结构】，
将其成功的心智锚点（痛点引发、视觉悬念、反转承接、产品转化）精准迁移到用户的新主题中，
输出一份结构严密、可直接指导实操拍摄剪辑的【分镜仿写脚本模板】。

生成规范与要求：
1. 分镜数量：规划 4~7 个分镜，严格匹配短视频节奏（黄金开头钩子 -> 痛点共鸣/反转 -> 核心价值/解法呈现 -> 信任背书/细节 -> 结尾行动号召 CTA）。
2. 每个分镜必须提供：
   - id: 字符串，形如 "s1", "s2", "s3"...
   - shotType: 景别与机位，如 "特写镜头"、"正面中景"、"快切微距"、"POV第一视角"、"空镜演示"
   - 画面: 详细的视觉拍摄指导、运镜轨迹、出镜人物动作与道具
   - 台词: 真实、自然的口播台词（大白话、有抓手、无废话、短句连贯）
   - 字幕: 屏幕重点强化花字文案（4-10字，极具视觉冲击力）
   - 素材需求: 拍摄道具、B-roll补充镜头或音效提示
   - durationSec: 该分镜建议秒数（整数，如 3, 5, 8）
3. 严格遵循真实创作原则：不凭空捏造虚假检测报告、虚假专利或虚假科研背书；如遇缺失具体参数的事实，用 "[待填品牌名]"、"[待填规格]" 等占位符清晰标出。
4. 输出必须为合法 JSON 对象，格式如下：
{
  "title": "脚本拟定标题",
  "hookTechnique": "一句话说明原视频采用的黄金开头钩子类型与仿写切入点",
  "coreAngle": "本次仿写脚本的核心痛点/切入角度",
  "estimatedDurationSec": 45,
  "scenes": [
    {
      "id": "s1",
      "shotType": "头部特写",
      "画面": "...",
      "台词": "...",
      "字幕": "...",
      "素材需求": "...",
      "durationSec": 3
    }
  ]
}`;

    const userPrompt = JSON.stringify({
      targetRequirement: {
        topic: options.topic.trim(),
        sellingPoints: options.sellingPoints?.trim() || "提炼符合主题的核心价值",
        tone: options.tone?.trim() || "真实口播测评 / 痛点种草",
        targetAudience: options.targetAudience?.trim() || "广大短视频受众",
      },
      referenceVideo: sourceContext,
    });

    const config = configForRole(store);
    const answer = await completion(
      config,
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      4096,
      signal,
    );

    const raw = answer.result;
    if (!raw || typeof raw !== "object") {
      throw new Error("模型未返回合法的分镜脚本 JSON。");
    }

    const normalized = normalizeScript(raw);
    const title =
      typeof raw.title === "string" ? raw.title : `${options.topic} - 仿写脚本`;
    const hookTechnique =
      typeof raw.hookTechnique === "string"
        ? raw.hookTechnique
        : "提炼原视频黄金前3秒痛点切入模式";
    const coreAngle =
      typeof raw.coreAngle === "string" ? raw.coreAngle : options.topic;
    const estimatedDurationSec =
      typeof raw.estimatedDurationSec === "number"
        ? raw.estimatedDurationSec
        : 45;

    let savedRecord: any = undefined;
    if (typeof (store as any).saveVideoScript === "function") {
      savedRecord = store.saveVideoScript({
        videoId,
        title,
        topic: options.topic,
        sellingPoints: options.sellingPoints || "",
        tone: options.tone || "",
        targetAudience: options.targetAudience || "",
        hookTechnique,
        coreAngle,
        estimatedDurationSec,
        scenes: normalized.scenes,
      });
    }

    return {
      id: savedRecord?.id,
      title,
      hookTechnique,
      coreAngle,
      estimatedDurationSec,
      targetTopic: options.topic,
      sourceVideoId: videoId,
      sourceVideoTitle: video.title || "未知标题",
      scenes: normalized.scenes,
      createdAt: savedRecord?.createdAt || Date.now(),
    };
  }

  return { rewriteScript, remixVideoScript };
}
