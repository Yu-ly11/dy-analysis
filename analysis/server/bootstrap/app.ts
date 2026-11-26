import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { ensureDefaultTemplates } from "../modules/research/prompts.ts";
import { createServices } from "./services.ts";

import {
  openDatabase,
  type WorkbenchStore,
} from "../infrastructure/sqlite/store.ts";

import { detectRuntime } from "../infrastructure/media/health.ts";

import {
  getModelConfig,
  getPairingToken,
  publicModelConfig,
} from "../modules/settings/service.ts";

import { analysisRoutes } from "../modules/analysis/routes.ts";
import { creationRoutes } from "../modules/creation/routes.ts";
import { evaluationRoutes } from "../modules/evaluation/routes.ts";
import { eventsRoutes } from "../transport/http/events.ts";
import { researchRoutes } from "../modules/research/routes.ts";
import { runsRoutes } from "../modules/research/run-routes.ts";
import { settingsRoutes } from "../modules/settings/routes.ts";
import { templatesRoutes } from "../modules/settings/template-routes.ts";
import { syncRoutes } from "../modules/sync/routes.ts";
import { videosRoutes } from "../modules/videos/routes.ts";
import { fileResponse } from "../transport/http/files.ts";
import { fail, json, jsonBody, safeId } from "../transport/http/primitives.ts";
import { projectRoot } from "./paths.ts";
import { createProcessSupervisor } from "./processes.ts";

const routes = [
  videosRoutes,
  analysisRoutes,
  settingsRoutes,
  researchRoutes,
  runsRoutes,
  creationRoutes,
  templatesRoutes,
  evaluationRoutes,
  syncRoutes,
  eventsRoutes,
];
export interface ServerOptions {
  store?: WorkbenchStore;
  port?: number;
  startWorker?: boolean;
  staticDir?: string;
}
export function createWorkbenchServer(options: ServerOptions = {}) {
  const store = options.store || openDatabase();
  const port = options.port ?? Number(process.env.PORT || 4173);
  const staticDir = path.resolve(
    options.staticDir || path.join(projectRoot, "dist"),
  );
  ensureDefaultTemplates(store);
  const subscribers = new Set<ServerResponse>();
  let runtimeCache: {
    value: Awaited<ReturnType<typeof detectRuntime>>;
    expires: number;
  } | null = null;
  let runtimePending: Promise<
    Awaited<ReturnType<typeof detectRuntime>>
  > | null = null;
  async function runtimeHealth() {
    if (runtimeCache && runtimeCache.expires > Date.now())
      return runtimeCache.value;
    if (!runtimePending)
      runtimePending = detectRuntime()
        .then((value) => {
          runtimeCache = { value, expires: Date.now() + 30000 };
          return value;
        })
        .finally(() => {
          runtimePending = null;
        });
    return runtimePending;
  }
  const approvedOrigins = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
  ]);
  function redact(message: string) {
    try {
      const key = getModelConfig(store).apiKey;
      if (key) return message.split(key).join("[已隐藏]");
    } catch {}
    return message;
  }
  function pluginAuth(req: IncomingMessage) {
    const bearer = req.headers.authorization || "",
      expected = `Bearer ${getPairingToken(store)}`;
    const a = Buffer.from(bearer),
      b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      throw fail("插件配对凭证无效，请在工作台复制最新凭证", 401);
  }
  function validateSource(body: any) {
    if (!safeId(body.sourceId)) throw fail("sourceId 格式错误");
  }
  const processes = createProcessSupervisor(
    store.dataDir,
    options.startWorker !== false && process.env.WORKBENCH_NO_WORKER !== "1",
    redact,
  );
  const context = { store, port, subscribers, services: createServices(store) };
  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      const rawHost = req.headers.host || "";
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(rawHost))
        throw fail("仅允许通过本机地址访问", 403);
      const origin = req.headers.origin;
      const url = new URL(req.url || "/", `http://${rawHost}`),
        pathname = decodeURIComponent(url.pathname);
      const pluginPath =
        pathname === "/api/sync" || pathname.startsWith("/api/extension/");
      const extensionOrigin =
        !!origin && /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
      if (
        origin &&
        !approvedOrigins.has(origin) &&
        !(pluginPath && extensionOrigin)
      )
        throw fail("请求来源未获允许", 403);
      if (req.headers["sec-fetch-site"] === "cross-site" && !extensionOrigin)
        throw fail("不接受跨站请求", 403);
      if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
          "Access-Control-Allow-Headers":
            "Content-Type,Authorization,X-File-Name,Last-Event-ID",
          "Access-Control-Max-Age": "600",
        });
        res.end();
        return;
      }
      if (pathname === "/api/extension/pair" && req.method === "POST") {
        // Only a browser extension with loopback permission may bootstrap pairing.
        // Ordinary web pages cannot obtain the credential through this route.
        if (!extensionOrigin) throw fail("请从浏览器采集插件发起本机连接", 403);
        await jsonBody(req);
        return json(res, 200, { pairingToken: getPairingToken(store) });
      }
      if (pluginPath) pluginAuth(req);
      const method = req.method || "GET";
      if (pathname === "/api/health" && method === "GET") {
        const model = publicModelConfig(store);
        return json(res, 200, {
          ok: true,
          version: "1.1.0",
          runtime: await runtimeHealth(),
          ...processes.health(),
          modelConfigured: !!model.baseUrl && !!model.model,
        });
      }

      const request = { req, res, url, pathname, method };
      for (const route of routes) if (await route(request, context)) return;
      if (pathname.startsWith("/api/")) throw fail("接口不存在", 404);
      if (!["GET", "HEAD"].includes(method))
        throw fail("不支持此请求方法", 405);
      if (pathname.startsWith("/media/"))
        return await fileResponse(
          req,
          res,
          path.join(store.dataDir, "media"),
          pathname.slice("/media/".length),
          true,
        );
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'",
      );
      if (!existsSync(staticDir)) {
        res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          '<!doctype html><meta charset="utf-8"><title>抖音分析助手</title><h1>前端尚未构建</h1><p>在 analysis 目录运行 npm run build，再重新打开页面。</p>',
        );
        return;
      }
      const relative =
        pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      await fileResponse(req, res, staticDir, relative);
    } catch (error: any) {
      if (res.headersSent || res.destroyed) {
        res.end();
        return;
      }
      const rawMessage = String(error?.message || "未知错误");
      const friendlyDetail = /FOREIGN KEY constraint failed/i.test(rawMessage)
        ? "操作未完成：该记录仍被其他数据引用，无法直接删除。"
        : /database is locked|SQLITE_BUSY/i.test(rawMessage)
          ? "本机数据库正忙，请稍后重试。"
          : /UNIQUE constraint failed/i.test(rawMessage)
            ? "记录已存在，请勿重复提交。"
            : rawMessage;
      const status = error.status || (error instanceof URIError ? 400 : 500);
      json(res, status, {
        error: redact(
          status < 500
            ? friendlyDetail
            : "服务处理失败，请查看提示信息或稍后重试",
        ),
        ...(status >= 500
          ? {
              detail: redact(friendlyDetail).slice(0, 1000),
            }
          : {}),
      });
    }
  });
  server.requestTimeout = 10 * 60 * 1000;
  server.headersTimeout = 60000;

  async function close() {
    await processes.close();
    for (const res of subscribers) res.end();
    await new Promise<void>((resolve) => {
      if (!server.listening) resolve();
      else server.close(() => resolve());
    });
    if (!options.store) store.close();
  }
  return {
    server,
    store,
    startWorker: processes.startWorker,
    startAgentWorker: processes.startAgentWorker,
    close,
    port,
  };
}
