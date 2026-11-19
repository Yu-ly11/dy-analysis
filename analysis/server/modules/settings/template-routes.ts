import {
  fail,
  json,
  jsonBody,
  requireRecord,
} from "../../transport/http/primitives.ts";
import type { HttpRequest, RouteContext } from "../../transport/http/types.ts";

export async function templatesRoutes(
  request: HttpRequest,
  context: RouteContext<
    | "createPromptTemplate"
    | "deletePromptTemplate"
    | "listPromptTemplates"
    | "templateVersions"
    | "updatePromptTemplate"
  >,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/prompt-templates" && method === "GET")
    return json(res, 200, { items: store.listPromptTemplates() });
  if (pathname === "/api/prompt-templates" && method === "POST") {
    const body = requireRecord(await jsonBody(req));
    const kind = body.kind === "system" ? "system" : "user";
    if (
      typeof body.name !== "string" ||
      !body.name.trim() ||
      body.name.length > 120
    )
      throw fail("请填写模板名称");
    if (
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 20000
    )
      throw fail("模板内容不能为空且不能超过2万字");
    return json(
      res,
      201,
      store.createPromptTemplate(kind, body.name.trim(), body.text.trim()),
    );
  }
  match = /^\/api\/prompt-templates\/([^/]+)\/versions$/.exec(pathname);
  if (match && method === "GET")
    return json(res, 200, { items: store.templateVersions(match[1]) });
  match = /^\/api\/prompt-templates\/([^/]+)$/.exec(pathname);
  if (match && method === "PUT") {
    const body = requireRecord(await jsonBody(req));
    return json(
      res,
      200,
      store.updatePromptTemplate(match[1], {
        name:
          typeof body.name === "string" && body.name.trim()
            ? body.name.trim().slice(0, 120)
            : undefined,
        text:
          typeof body.text === "string" && body.text.trim()
            ? body.text.trim().slice(0, 20000)
            : undefined,
      }),
    );
  }
  if (match && method === "DELETE") {
    await jsonBody(req).catch(() => ({}));
    store.deletePromptTemplate(match[1]);
    return json(res, 200, { ok: true });
  }
  // ── 评测 ───────────────────────────────────────────────────────

  return false;
}
