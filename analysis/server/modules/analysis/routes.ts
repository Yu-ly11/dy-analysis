import {
  fail,
  json,
  jsonBody,
  requireRecord,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function analysisRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "analysesForVideo"
    | "batches"
    | "fullAnalysesForVideo"
    | "getAnalysis"
    | "getBatch"
    | "getFullAnalysis"
    | "getJob"
    | "getTranscript"
    | "getVideo"
    | "latestTranscripts"
    | "retryJob"
    | "transcriptsForVideo"
    | "deleteBatch"
    | "deleteJob"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, services } = context;
  let match: RegExpExecArray | null;
  match = /^\/api\/videos\/([^/]+)\/analyses$/.exec(pathname);
  if (match && method === "GET")
    return json(res, 200, { items: store.analysesForVideo(match[1]) });
  match = /^\/api\/videos\/([^/]+)\/full-analyses$/.exec(pathname);
  if (match && method === "GET")
    return json(res, 200, { items: store.fullAnalysesForVideo(match[1]) });
  match = /^\/api\/videos\/([^/]+)\/transcripts$/.exec(pathname);
  if (match && method === "GET") {
    const items = store.transcriptsForVideo(match[1]);
    return json(res, 200, {
      items,
      latestVersion: items[0]?.version ?? null,
      latestId: items[0]?.id ?? null,
    });
  }
  match = /^\/api\/videos\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const video = store.getVideo(match[1]);
    if (!video) throw fail("视频不存在", 404);
    return json(res, 200, video);
  }
  if (pathname === "/api/analysis" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    return json(res, 201, services.analysis.submitAnalysis(body));
  }
  if (pathname === "/api/transcriptions" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    return json(res, 201, services.analysis.submitTranscription(body));
  }
  if (pathname === "/api/transcripts/all" && method === "GET")
    return json(res, 200, { items: store.latestTranscripts() });
  match = /^\/api\/transcripts\/([^/]+)\/revisions$/.exec(pathname);
  if (match && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    return json(res, 201, services.analysis.reviseTranscript(match[1], body));
  }
  match = /^\/api\/transcripts\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const transcript = store.getTranscript(match[1]);
    if (!transcript) throw fail("转写版本不存在", 404);
    return json(res, 200, transcript);
  }
  match = /^\/api\/full-analyses\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const analysis = store.getFullAnalysis(match[1]);
    if (!analysis) throw fail("全片分析结果不存在", 404);
    return json(res, 200, analysis);
  }
  if (pathname === "/api/batches" && method === "GET")
    return json(res, 200, { items: store.batches() });
  match = /^\/api\/batches\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const batch = store.getBatch(match[1]);
    if (!batch) throw fail("分析批次不存在", 404);
    return json(res, 200, batch);
  }
  if (match && method === "DELETE") {
    return json(res, 200, store.deleteBatch(match[1]));
  }
  match = /^\/api\/jobs\/([^/]+)\/retry$/.exec(pathname);
  if (match && method === "POST") {
    await jsonBody(req);
    return json(res, 200, store.retryJob(match[1]));
  }
  match = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const job = store.getJob(match[1]);
    if (!job) throw fail("任务不存在", 404);
    return json(res, 200, job);
  }
  if (match && method === "DELETE") {
    return json(res, 200, store.deleteJob(match[1]));
  }
  match = /^\/api\/analyses\/([^/]+)$/.exec(pathname);
  if (match && method === "GET") {
    const analysis = store.getAnalysis(match[1]);
    if (!analysis) throw fail("分析结果不存在", 404);
    return json(res, 200, analysis);
  }

  return false;
}
