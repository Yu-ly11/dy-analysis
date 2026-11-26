import { resumeRun } from "./agent.ts";

import {
  fail,
  json,
  jsonBody,
  requireRecord,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function runsRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "addRunMessage"
    | "addToolCall"
    | "analysesForVideo"
    | "briefsForProject"
    | "comparisonsForProject"
    | "createAnalysis"
    | "createPromptTemplate"
    | "dataDir"
    | "fullAnalysesForVideo"
    | "getBrief"
    | "getJob"
    | "getModelProfile"
    | "getOutline"
    | "getProject"
    | "getRoleBinding"
    | "getRun"
    | "getScriptVersion"
    | "getServiceConnection"
    | "getSetting"
    | "getTranscript"
    | "getVideo"
    | "insertBrief"
    | "insertComparison"
    | "insertOutline"
    | "insertScriptVersion"
    | "insertTranscriptVersion"
    | "latestTranscript"
    | "listPromptTemplates"
    | "outlinesForProject"
    | "projectMaterials"
    | "runMessages"
    | "scriptVersionsForProject"
    | "toolCallsForRun"
    | "transcriptsForVideo"
    | "updateBriefStatus"
    | "updateOutlineStatus"
    | "updateRun"
    | "updateToolCall"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  match = /^\/api\/runs\/([^/]+)\/messages$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    if (
      typeof body.content !== "string" ||
      !body.content.trim() ||
      body.content.length > 6000
    )
      throw fail("消息内容不能为空且不能超过6000字");
    resumeRun(store, match[1], body.content.trim());
    return json(res, 200, store.getRun(match[1]));
  }
  match = /^\/api\/runs\/([^/]+)\/confirmations$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const run = store.getRun(match[1]);
    if (!run) throw fail("运行不存在", 404);
    if (body.proposalType === "brief") {
      const brief = store.getBrief(String(body.proposalId));
      if (!brief || brief.projectId !== run.projectId)
        throw fail("提案不存在", 404);
      if (body.accepted === true) {
        store.updateBriefStatus(brief.id, "confirmed");
        store.addRunMessage(run.id, {
          role: "user",
          kind: "notice",
          content: { confirmed: "brief", briefId: brief.id },
        });
      } else {
        store.updateBriefStatus(brief.id, "superseded");
        store.addRunMessage(run.id, {
          role: "user",
          kind: "notice",
          content: { rejected: "brief", briefId: brief.id },
        });
      }
    } else if (body.proposalType === "outline") {
      const outline = store.getOutline(String(body.proposalId));
      if (!outline || outline.projectId !== run.projectId)
        throw fail("提案不存在", 404);
      if (body.accepted === true) {
        store.updateOutlineStatus(outline.id, "confirmed");
        store.addRunMessage(run.id, {
          role: "user",
          kind: "notice",
          content: { confirmed: "outline", outlineId: outline.id },
        });
      } else {
        store.updateOutlineStatus(outline.id, "superseded");
        store.addRunMessage(run.id, {
          role: "user",
          kind: "notice",
          content: { rejected: "outline", outlineId: outline.id },
        });
      }
    } else throw fail("提案类型仅支持 brief 或 outline");
    resumeRun(store, match[1]);
    return json(res, 200, store.getRun(match[1]));
  }
  match = /^\/api\/runs\/([^/]+)\/cancel$/.exec(pathname);
  if (match && method === "POST") {
    await jsonBody(req).catch(() => ({}));
    const run = store.getRun(match[1]);
    if (!run) throw fail("运行不存在", 404);
    if (["queued", "running", "waiting_for_input"].includes(run.status))
      store.updateRun(match[1], { status: "cancelled" });
    return json(res, 200, store.getRun(match[1]));
  }
  match = /^\/api\/runs\/([^/]+)\/resume$/.exec(pathname);
  if (match && method === "POST") {
    const body = await jsonBody(req).catch(() => ({}));
    const message =
      body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      typeof (body as Record<string, unknown>).content === "string"
        ? String((body as Record<string, unknown>).content).trim().slice(0, 6000)
        : undefined;
    resumeRun(store, match[1], message || undefined);
    return json(res, 200, store.getRun(match[1]));
  }
  match = /^\/api\/runs\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const run = store.getRun(match[1]);
    if (!run) throw fail("运行不存在", 404);
    return json(res, 200, {
      ...run,
      messages: store.runMessages(match[1]),
      toolCalls: store.toolCallsForRun(match[1]),
    });
  }
  // ── 脚本版本 ───────────────────────────────────────────────────

  return false;
}
