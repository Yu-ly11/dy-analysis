import {
  connectionApiKey,
  deleteModelProfile,
  deleteRoleBinding,
  deleteServiceConnection,
  getModelConfig,
  publicModelConfig,
  saveModelConfig,
  upsertModelProfile,
  upsertRoleBinding,
  upsertServiceConnection,
  validateConnectionInput,
  validateModelInput,
} from "./service.ts";

import {
  fail,
  json,
  jsonBody,
  requireRecord,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function settingsRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "addEvent"
    | "dataDir"
    | "deleteModelProfile"
    | "deleteRoleBinding"
    | "deleteServiceConnection"
    | "getModelProfile"
    | "getRoleBinding"
    | "getServiceConnection"
    | "getSetting"
    | "markProfileTested"
    | "modelProfiles"
    | "roleBindings"
    | "serviceConnections"
    | "setSetting"
    | "upsertModelProfile"
    | "upsertRoleBinding"
    | "upsertServiceConnection"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/settings/model" && method === "GET")
    return json(res, 200, publicModelConfig(store));
  if (pathname === "/api/settings/model" && method === "PUT")
    return json(res, 200, saveModelConfig(store, await jsonBody(req)));
  if (pathname === "/api/settings/model/test" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    validateModelInput(body);
    const saved = getModelConfig(store);
    const config = {
      ...saved,
      ...(body.baseUrl !== undefined
        ? { baseUrl: String(body.baseUrl).trim().replace(/\/+$/, "") }
        : {}),
      ...(body.model !== undefined ? { model: String(body.model).trim() } : {}),
      ...(body.apiKey?.trim() ? { apiKey: body.apiKey.trim() } : {}),
      ...(body.timeoutMs !== undefined
        ? {
            timeoutMs: Math.max(
              10000,
              Math.min(300000, Number(body.timeoutMs) || 90000),
            ),
          }
        : {}),
    };
    if (!config.baseUrl || !config.model)
      throw fail("请先填写 API 地址和支持图像输入的模型名称");
    return json(res, 200, await context.services.testModelConnection(config));
  }
  // ── 三层模型配置 ───────────────────────────────────────────────
  if (pathname === "/api/settings/connections" && method === "GET")
    return json(res, 200, { items: store.serviceConnections() });
  if (pathname === "/api/settings/connections" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      201,
      upsertServiceConnection(store, {
        name: body.name,
        baseUrl: body.baseUrl,
        apiKey: body.apiKey,
        timeoutMs: body.timeoutMs,
      }),
    );
  }
  if (pathname === "/api/settings/connections/models" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const connection =
      typeof body.connectionId === "string" && body.connectionId
        ? store.getServiceConnection(body.connectionId)
        : null;
    if (body.connectionId && !connection)
      throw fail("服务连接不存在", 404);
    const baseUrl =
      typeof body.baseUrl === "string" && body.baseUrl.trim()
        ? body.baseUrl.trim()
        : connection?.baseUrl || "";
    const timeoutMs =
      body.timeoutMs !== undefined
        ? Number(body.timeoutMs)
        : connection?.timeoutMs || 15000;
    validateConnectionInput({
      name: connection?.name || "模型探测",
      baseUrl,
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      timeoutMs,
    });
    const apiKey =
      typeof body.apiKey === "string" && body.apiKey.trim()
        ? body.apiKey.trim()
        : connection
          ? connectionApiKey(store, connection.id)
          : "";
    return json(
      res,
      200,
      await context.services.listConnectionModels({
        baseUrl,
        apiKey,
        timeoutMs,
      }),
    );
  }
  match = /^\/api\/settings\/connections\/([^/]+)$/.exec(pathname);
  if (match && method === "PUT") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      200,
      upsertServiceConnection(store, {
        id: match[1],
        name: body.name,
        baseUrl: body.baseUrl,
        apiKey: body.apiKey,
        clearKey: body.clearKey === true,
        timeoutMs: body.timeoutMs,
      }),
    );
  }
  if (match && method === "DELETE") {
    await jsonBody(req).catch(() => ({}));
    return json(res, 200, deleteServiceConnection(store, match[1]));
  }
  if (pathname === "/api/settings/model-profiles" && method === "GET")
    return json(res, 200, { items: store.modelProfiles() });
  if (pathname === "/api/settings/model-profiles" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      201,
      upsertModelProfile(store, {
        connectionId: body.connectionId,
        name: body.name,
        model: body.model,
        capabilities: body.capabilities,
        params: body.params,
      }),
    );
  }
  match = /^\/api\/settings\/model-profiles\/([^/]+)$/.exec(pathname);
  if (match && method === "PUT") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      200,
      upsertModelProfile(store, {
        id: match[1],
        connectionId: body.connectionId,
        name: body.name,
        model: body.model,
        capabilities: body.capabilities,
        params: body.params,
      }),
    );
  }
  if (match && method === "DELETE") {
    await jsonBody(req).catch(() => ({}));
    return json(res, 200, deleteModelProfile(store, match[1]));
  }
  match = /^\/api\/settings\/model-profiles\/([^/]+)\/test$/.exec(pathname);
  if (match && method === "POST") {
    const profile = store.getModelProfile(match[1]);
    if (!profile) throw fail("模型配置不存在", 404);
    const connection = store.getServiceConnection(profile.connectionId);
    if (!connection) throw fail("服务连接不存在", 404);
    const body = await jsonBody(req).catch(() => ({}));
    const capability = String(body.capability || "vision");
    if (!["vision", "asr", "agent", "text"].includes(capability))
      throw fail("测试能力类型无效");
    const config = {
      baseUrl: connection.baseUrl,
      model: profile.model,
      apiKey: connectionApiKey(store, connection.id),
      timeoutMs: connection.timeoutMs,
    };
    const result = await context.services.testCapability(
      config,
      capability,
      store.dataDir,
    );
    store.markProfileTested(match[1], capability);
    return json(res, 200, { ...result, testedCapability: capability });
  }
  if (pathname === "/api/settings/role-bindings" && method === "GET")
    return json(res, 200, { items: store.roleBindings() });
  match = /^\/api\/settings\/role-bindings\/([^/]+)$/.exec(pathname);
  if (match && method === "PUT") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      200,
      upsertRoleBinding(store, match[1], {
        kind: body.kind,
        profileId: body.profileId,
        config: body.config,
      }),
    );
  }
  if (match && method === "DELETE") {
    await jsonBody(req).catch(() => ({}));
    deleteRoleBinding(store, match[1]);
    return json(res, 200, { ok: true });
  }
  if (pathname === "/api/settings/transcript-defaults" && method === "GET") {
    const binding = store.getRoleBinding("asr");
    return json(res, 200, {
      engine: binding?.kind || "local",
      profileId: binding?.profileId || null,
    });
  }
  // ── 研究项目 ───────────────────────────────────────────────────

  return false;
}
