export type CreationStore =
  import("../settings/service.ts").ResolveRoleConfigStore &
    Pick<
      StoragePort,
      | "getBrief"
      | "getScriptVersion"
      | "insertScriptVersion"
      | "scriptVersionsForProject"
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
  configForRole: (store: CreationStore) => ModelConfig,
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

  return { rewriteScript };
}
