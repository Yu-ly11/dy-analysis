import { randomUUID } from "node:crypto";

import { getPairingToken, rotatePairingToken } from "../settings/service.ts";

import {
  fail,
  json,
  jsonBody,
  object,
  requireRecord,
  safeId,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";
import { parseImport } from "./import.ts";

function validateSource(body: any) {
  if (!safeId(body.sourceId)) throw fail("sourceId 格式错误");
}

export async function syncRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "addEvent"
    | "finishMediaRefresh"
    | "getSetting"
    | "pendingMediaRequests"
    | "setSetting"
    | "sources"
    | "sync"
    | "touchSource"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/settings/connection" && method === "GET")
    return json(res, 200, {
      baseUrl: `http://127.0.0.1:${port}`,
      pairingToken: getPairingToken(store),
      sources: store.sources(),
      pendingMediaRequests: store.pendingMediaRequests().length,
    });
  if (pathname === "/api/settings/connection/rotate" && method === "POST") {
    await jsonBody(req);
    return json(res, 200, { pairingToken: rotatePairingToken(store) });
  }
  if (pathname === "/api/import" && method === "POST") {
    const changes = parseImport(await jsonBody(req));
    const result = store.sync(`import-${randomUUID()}`, changes);
    return json(res, 200, {
      ...result,
      imported: result.updated,
      videos: changes.filter((c) => c.kind === "video").length,
    });
  }
  if (pathname === "/api/sync" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    validateSource(body);
    if (!Array.isArray(body.changes) || body.changes.length > 100)
      throw fail("每批同步最多 100 条记录");
    const kinds = ["video", "author", "comment", "batch"];
    for (const change of body.changes)
      if (
        !object(change) ||
        !kinds.includes(change.kind) ||
        !safeId(change.id) ||
        !Number.isSafeInteger(change.revision) ||
        change.revision < 0 ||
        !object(change.data)
      )
        throw fail("同步记录格式错误");
    return json(res, 200, store.sync(body.sourceId, body.changes));
  }
  if (pathname === "/api/extension/heartbeat" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    validateSource(body);
    store.touchSource(body.sourceId, body);
    store.addEvent("extension.heartbeat", { sourceId: body.sourceId });
    return json(res, 200, { ok: true, serverTime: Date.now() });
  }
  if (pathname === "/api/extension/requests" && method === "GET")
    return json(res, 200, { items: store.pendingMediaRequests() });
  match = /^\/api\/extension\/requests\/([^/]+)$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    validateSource(body);
    if (typeof body.ok !== "boolean" || (body.ok && !object(body.record)))
      throw fail("媒体刷新结果格式错误");
    const ok = store.finishMediaRefresh(match[1], body as any);
    if (!ok) throw fail("刷新请求不存在或已经完成", 409);
    store.touchSource(body.sourceId);
    return json(res, 200, { ok: true });
  }

  return false;
}
