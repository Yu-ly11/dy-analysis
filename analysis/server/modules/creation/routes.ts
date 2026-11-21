import { normalizeScript } from "./script.ts";

import {
  fail,
  json,
  jsonBody,
  requireRecord,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function creationRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "dataDir"
    | "getBrief"
    | "getModelProfile"
    | "getRoleBinding"
    | "getScriptVersion"
    | "getServiceConnection"
    | "getSetting"
    | "insertScriptVersion"
    | "scriptVersionsForProject"
    | "getVideo"
    | "analysesForVideo"
    | "fullAnalysesForVideo"
    | "transcriptsForVideo"
    | "saveVideoScript"
    | "scriptsForVideo"
    | "deleteVideoScript"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  match = /^\/api\/videos\/([^/]+)\/scripts$/.exec(pathname);
  if (match && method === "GET") {
    const items = store.scriptsForVideo(match[1]);
    return json(res, 200, { ok: true, items, scripts: items });
  }
  match = /^\/api\/video-scripts\/([^/]+)$/.exec(pathname);
  if (match && method === "DELETE") {
    store.deleteVideoScript(match[1]);
    return json(res, 200, { ok: true });
  }
  match = /^\/api\/videos\/([^/]+)\/remix-script$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const result = await context.services.remixVideoScript(
      store,
      match[1],
      {
        topic: typeof body.topic === "string" ? body.topic : "",
        sellingPoints:
          typeof body.sellingPoints === "string" ? body.sellingPoints : "",
        tone: typeof body.tone === "string" ? body.tone : "",
        targetAudience:
          typeof body.targetAudience === "string" ? body.targetAudience : "",
      },
    );
    return json(res, 200, { ok: true, result });
  }
  match = /^\/api\/projects\/([^/]+)\/scripts$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    if (
      !body.content ||
      typeof body.content !== "object" ||
      Array.isArray(body.content)
    )
      throw fail("脚本内容格式错误");
    const script = store.insertScriptVersion(
      match[1],
      normalizeScript(body.content),
      "user",
      typeof body.briefId === "string" ? body.briefId : null,
      typeof body.outlineId === "string" ? body.outlineId : null,
    );
    return json(res, 201, script);
  }
  match = /^\/api\/scripts\/([^/]+)\/versions$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const base = store.getScriptVersion(match[1]);
    if (!base) throw fail("脚本版本不存在", 404);
    if (
      !body.content ||
      typeof body.content !== "object" ||
      Array.isArray(body.content)
    )
      throw fail("脚本内容格式错误");
    const script = store.insertScriptVersion(
      base.projectId,
      normalizeScript(body.content),
      "user",
      base.briefId,
      base.outlineId,
    );
    return json(res, 201, script);
  }
  match = /^\/api\/scripts\/([^/]+)\/patches$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const base = store.getScriptVersion(match[1]);
    if (!base) throw fail("脚本版本不存在", 404);
    const versions = store.scriptVersionsForProject(base.projectId);
    if (versions[0] && versions[0].id !== base.id)
      throw fail(
        `脚本已被编辑（最新版本${versions[0].version}），请基于最新版本重新比较后修改`,
        409,
      );
    if (
      !Array.isArray(body.sceneIds) ||
      !body.sceneIds.length ||
      body.sceneIds.length > 100 ||
      !body.sceneIds.every((id: unknown) => typeof id === "string")
    )
      throw fail("请选择要修改的分镜");
    if (
      typeof body.patch !== "string" ||
      !body.patch.trim() ||
      body.patch.length > 6000
    )
      throw fail("请填写修改说明");
    const script = await context.services.rewriteScript(
      store,
      base.id,
      body.sceneIds,
      body.patch,
    );
    return json(res, 201, script);
  }
  // ── 提示词模板 ─────────────────────────────────────────────────

  return false;
}
