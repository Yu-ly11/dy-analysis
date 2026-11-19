import {
  fail,
  json,
  jsonBody,
  requireRecord,
  safeId,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function evaluationRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "createEvaluationReview"
    | "createEvaluationSample"
    | "evaluationReviews"
    | "evaluationSamples"
    | "evaluationStats"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/evaluation/samples" && method === "GET")
    return json(res, 200, {
      items: store.evaluationSamples(),
      stats: store.evaluationStats(),
    });
  if (pathname === "/api/evaluation/samples" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    if (!safeId(body.videoId)) throw fail("请选择评测视频");
    const kind = ["hook", "full", "transcript"].includes(body.kind)
      ? body.kind
      : "hook";
    if (
      !body.reference ||
      typeof body.reference !== "object" ||
      Array.isArray(body.reference)
    )
      throw fail("请填写人工参考");
    return json(
      res,
      201,
      store.createEvaluationSample(body.videoId, kind, body.reference, {
        windowSeconds:
          body.windowSeconds === undefined
            ? null
            : Number(body.windowSeconds) || null,
        notes: typeof body.notes === "string" ? body.notes.slice(0, 2000) : "",
        heldOut: body.heldOut === true,
      }),
    );
  }
  match = /^\/api\/evaluation\/reviews\/([^/]+)$/.exec(pathname);
  if (match && method === "GET")
    return json(res, 200, { items: store.evaluationReviews(match[1]) });
  if (pathname === "/api/evaluation/reviews" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    if (!safeId(body.sampleId)) throw fail("评测样本无效");
    if (!safeId(body.analysisId)) throw fail("分析结果无效");
    if (!["support", "doubt", "error"].includes(body.verdict))
      throw fail("结论仅支持 支持/存疑/错误");
    return json(
      res,
      201,
      store.createEvaluationReview(
        body.sampleId,
        body.analysisId,
        body.verdict,
        typeof body.reason === "string" ? body.reason : "",
      ),
    );
  }

  return false;
}
