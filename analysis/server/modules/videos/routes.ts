import {
  clampInt,
  fail,
  json,
  jsonBody,
  requireRecord,
  safeId,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";
import { upload } from "../../transport/http/upload.ts";

export async function videosRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "addEvent"
    | "collectionBatches"
    | "dashboard"
    | "dataDir"
    | "deleteVideos"
    | "getVideo"
    | "hideVideos"
    | "listVideos"
    | "setLocalMedia"
    | "setVideoMediaMetadata"
    | "transaction"
    | "upsertEntity"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/dashboard" && method === "GET")
    return json(res, 200, store.dashboard());
  if (pathname === "/api/collection-batches" && method === "GET")
    return json(res, 200, { items: store.collectionBatches() });
  if (pathname === "/api/videos" && method === "GET")
    return json(
      res,
      200,
      store.listVideos({
        search: (url.searchParams.get("search") || "").slice(0, 1000),
        status: url.searchParams.get("status") || "all",
        batchId: url.searchParams.get("batchId") || "all",
        sort: url.searchParams.get("sort") || "newest",
        page: clampInt(url.searchParams.get("page"), 1, 1000000),
        limit: clampInt(url.searchParams.get("limit"), 24, 100),
      }),
    );
  if (pathname === "/api/videos/upload" && method === "POST")
    return await upload(store, req, res);
  if (
    (pathname === "/api/videos/hide" ||
      pathname === "/api/videos/restore" ||
      pathname === "/api/videos/delete") &&
    method === "POST"
  ) {
    const body = requireRecord(await jsonBody(req));
    if (
      !Array.isArray(body.videoIds) ||
      !body.videoIds.length ||
      body.videoIds.length > 100 ||
      !body.videoIds.every(safeId)
    )
      throw fail("请选择1–100条有效视频");
    if (pathname === "/api/videos/delete") {
      return json(
        res,
        200,
        store.deleteVideos([...new Set(body.videoIds)] as string[]),
      );
    }
    return json(
      res,
      200,
      store.hideVideos(
        [...new Set(body.videoIds)] as string[],
        pathname.endsWith("/restore"),
      ),
    );
  }

  return false;
}
