import type { StoragePort } from "../../../contracts/storage.ts";
import type { ModelConfig } from "../../../contracts/types.ts";
import { fail, safeId } from "../shared/validation.ts";
export type AnalysisStore = Pick<
  StoragePort,
  "createAnalysis" | "getTranscript" | "insertTranscriptVersion"
>;
export function createAnalysisService(
  store: AnalysisStore,
  configForRole: (role: "vision" | "asr") => ModelConfig,
) {
  function validVideos(body: Record<string, any>) {
    if (!Array.isArray(body.videoIds) || !body.videoIds.every(safeId))
      throw fail("请选择有效的视频 ID");
  }
  function submitAnalysis(body: Record<string, any>) {
    validVideos(body);
    const mode = body.mode === undefined ? "hook" : body.mode;
    if (!["hook", "full"].includes(mode)) throw fail("不支持的分析类型");
    const model = configForRole("vision");
    if (!model.baseUrl || !model.model)
      throw fail("请先在设置中保存模型 API 地址和模型名称，再开始分析", 409);
    return store.createAnalysis(
      body.videoIds,
      body.windowSeconds === undefined ? 5 : body.windowSeconds,
      mode as "hook" | "full",
    );
  }
  function submitTranscription(body: Record<string, any>) {
    validVideos(body);
    const engine = body.engine === undefined ? undefined : body.engine;
    if (engine !== undefined && !["local", "api"].includes(engine))
      throw fail("识别引擎仅支持 local 或 api");
    if (engine === "api") configForRole("asr"); // 提前校验 API 用途绑定可用
    return store.createAnalysis(body.videoIds, 5, "transcript", { engine });
  }
  function reviseTranscript(id: string, body: Record<string, any>) {
    const parent = store.getTranscript(id);
    if (!parent) throw fail("转写版本不存在", 404);
    if (
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 200000
    )
      throw fail("校正文本不能为空且不能超过20万字");
    let segments = Array.isArray(body.segments)
      ? body.segments
          .filter(
            (segment: any) =>
              segment &&
              typeof segment.id === "string" &&
              typeof segment.text === "string",
          )
          .map((segment: any, index: number) => ({
            id: String(segment.id).slice(0, 60) || `r${index}`,
            start:
              typeof segment.start === "number" &&
              Number.isFinite(segment.start)
                ? segment.start
                : undefined,
            end:
              typeof segment.end === "number" && Number.isFinite(segment.end)
                ? segment.end
                : undefined,
            text: String(segment.text).slice(0, 4000),
          }))
          .slice(0, 2000)
      : [];
    const normalizedText = (value: string) => value.replace(/\s+/g, " ").trim();
    if (
      !segments.length ||
      normalizedText(segments.map((s: any) => s.text).join("\n")) !==
        normalizedText(body.text)
    )
      segments = [
        {
          id: "edited",
          text: body.text.trim(),
          start: undefined,
          end: undefined,
        },
      ];
    const hasTiming =
      segments.length &&
      segments.every(
        (segment: any) =>
          Number.isFinite(segment.start) &&
          Number.isFinite(segment.end) &&
          segment.end > segment.start,
      );
    const revision = store.insertTranscriptVersion(parent.videoId, {
      mediaVersion: parent.mediaVersion,
      source: "human_revision",
      parentVersionId: parent.id,
      text: String(body.text).trim(),
      segments,
      timing: hasTiming ? "segment" : "none",
      timingSource: hasTiming ? "人工校正" : null,
      language: parent.language,
    });
    return revision;
  }
  return { submitAnalysis, submitTranscription, reviseTranscript };
}
