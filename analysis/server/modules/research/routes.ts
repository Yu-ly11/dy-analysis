import { AGENT_SYSTEM_PROMPT_VERSION } from "./prompts.ts";

import {
  fail,
  json,
  jsonBody,
  requireRecord,
  safeId,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function researchRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "addProjectMaterials"
    | "addRunMessage"
    | "analysesForVideo"
    | "briefsForProject"
    | "comparisonsForProject"
    | "createProject"
    | "createRun"
    | "dataDir"
    | "deleteProject"
    | "fullAnalysesForVideo"
    | "getModelProfile"
    | "getProject"
    | "getPromptTemplate"
    | "getRoleBinding"
    | "getServiceConnection"
    | "getSetting"
    | "getVideo"
    | "insertComparison"
    | "latestTranscript"
    | "listProjects"
    | "outlinesForProject"
    | "projectMaterials"
    | "removeProjectMaterial"
    | "runForProject"
    | "scriptVersionsForProject"
    | "updateProject"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/projects" && method === "GET")
    return json(res, 200, { items: store.listProjects() });
  if (pathname === "/api/projects" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    if (
      typeof body.title !== "string" ||
      !body.title.trim() ||
      body.title.length > 200
    )
      throw fail("请填写项目标题");
    return json(
      res,
      201,
      store.createProject(
        body.title.trim(),
        typeof body.goal === "string" ? body.goal.slice(0, 4000) : "",
      ),
    );
  }
  match = /^\/api\/projects\/([^/]+)\/materials\/([^/]+)$/.exec(pathname);
  if (match && method === "DELETE") {
    await jsonBody(req).catch(() => ({}));
    store.removeProjectMaterial(match[1], match[2]);
    return json(res, 200, { ok: true });
  }
  match = /^\/api\/projects\/([^/]+)\/materials$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    if (
      !Array.isArray(body.videoIds) ||
      !body.videoIds.length ||
      body.videoIds.length > 100 ||
      !body.videoIds.every(safeId)
    )
      throw fail("请选择1–100条有效视频");
    return json(res, 200, store.addProjectMaterials(match[1], body.videoIds));
  }
  match = /^\/api\/projects\/([^/]+)\/runs$/.exec(pathname);
  if (match && method === "POST") {
    const project = store.getProject(match[1]);
    if (!project) throw fail("研究项目不存在", 404);
    if (!store.projectMaterials(match[1]).length)
      throw fail("当前项目还没有视频素材，请先加入至少一条视频后再启动 Agent。", 400);
    const body = requireRecord(await jsonBody(req));
    const goal =
      typeof body.goal === "string" && body.goal.trim()
        ? body.goal.trim().slice(0, 4000)
        : project.goal || "";
    if (!goal) throw fail("请先填写研究目标");
    let templateId: string | null =
      typeof body.templateId === "string" && body.templateId
        ? body.templateId
        : null;
    let templateVersion: number | null = null;
    let templateText = "";
    if (templateId) {
      const template = store.getPromptTemplate(templateId);
      if (!template || template.kind !== "user")
        throw fail("提示词模板不存在", 404);
      templateVersion = template.currentVersion;
      templateText = template.text;
    }
    const variables = {
      研究目标: goal,
      ...(body.variables &&
      typeof body.variables === "object" &&
      !Array.isArray(body.variables)
        ? body.variables
        : {}),
    };
    const run = store.createRun(match[1], {
      goal,
      templateId,
      systemVersion: AGENT_SYSTEM_PROMPT_VERSION,
      userTemplateVersion: templateVersion,
      promptSnapshot: {
        goal,
        templateId,
        templateVersion,
        variables,
        renderedUserPrompt: templateText.replace(
          /\{\{([^}]+)\}\}/g,
          (_: string, key: string) =>
            String(variables[key.trim()] ?? `[待补充：${key.trim()}]`),
        ),
      },
      variables,
    });
    store.addRunMessage(run.id, { role: "user", kind: "chat", content: goal });
    return json(res, 201, run);
  }
  match = /^\/api\/projects\/([^/]+)\/compare$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const goal =
      typeof body.goal === "string" && body.goal.trim()
        ? body.goal.trim().slice(0, 2000)
        : "";
    if (!goal) throw fail("请填写比较目标");
    return json(
      res,
      201,
      await context.services.compareProject(
        store,
        match[1],
        goal,
        Array.isArray(body.videoIds) && body.videoIds.every(safeId)
          ? body.videoIds.slice(0, 20)
          : undefined,
      ),
    );
  }
  match = /^\/api\/projects\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const project = store.getProject(match[1]);
    if (!project) throw fail("研究项目不存在", 404);
    return json(res, 200, {
      ...project,
      materials: store.projectMaterials(match[1]),
      run: store.runForProject(match[1]),
      briefs: store.briefsForProject(match[1]),
      outlines: store.outlinesForProject(match[1]),
      scripts: store.scriptVersionsForProject(match[1]),
      comparisons: store.comparisonsForProject(match[1]),
    });
  }
  if (match && method === "PUT") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      200,
      store.updateProject(match[1], {
        title:
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim().slice(0, 200)
            : undefined,
        goal:
          typeof body.goal === "string" ? body.goal.slice(0, 4000) : undefined,
        status: typeof body.status === "string" ? body.status : undefined,
      }),
    );
  }
  if (match && method === "DELETE") {
    await jsonBody(req).catch(() => ({}));
    store.deleteProject(match[1]);
    return json(res, 200, { ok: true });
  }
  // ── Agent 运行 ─────────────────────────────────────────────────

  return false;
}
