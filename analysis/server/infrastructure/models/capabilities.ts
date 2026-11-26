import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import type { ModelConfig } from "../../../contracts/types.ts";
import { projectRoot } from "../../bootstrap/paths.ts";
import { fail } from "../../modules/shared/validation.ts";
import { runProcess } from "../media/process.ts";
import { runtimePaths } from "../media/runtime.ts";
import { transcribeApi } from "./asr-api.ts";
import { completion } from "./chat-client.ts";
import { testModelConnection } from "./probe.ts";
export async function testCapability(
  config: ModelConfig,
  capability: string,
  dataDir: string,
) {
  if (capability === "vision") return testModelConnection(config);
  if (capability === "asr") {
    const source = path.join(projectRoot, "tests/fixtures/media/sample.mp4");
    if (!existsSync(source))
      throw fail("缺少测试音频样本 tests/fixtures/media/sample.mp4");
    const temporary = path.join(dataDir, `asr-test-${randomUUID()}.wav`);
    await runProcess(
      runtimePaths().ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-t",
        "5",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        temporary,
      ],
      30000,
    );
    try {
      const outcome = await transcribeApi(config, { audioPath: temporary });
      return {
        ok: true,
        asrSupported: true,
        textPreview: outcome.text.slice(0, 80),
        elapsedMs: outcome.elapsedMs,
        model: config.model,
      };
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  const started = Date.now();
  const answer = await completion(
    config,
    [{ role: "user", content: '只返回JSON对象{"ok":true}' }],
    100,
  );
  return {
    ok: true,
    [capability === "agent" ? "agentFormatSupported" : "textSupported"]: true,
    model: answer.model,
    elapsedMs: Date.now() - started,
    usage: answer.usage,
  };
}

export async function listConnectionModels(
  config: Pick<ModelConfig, "baseUrl" | "apiKey" | "timeoutMs">,
) {
  if (!config.baseUrl)
    throw fail("请先填写 API 地址");
  let url: URL;
  try {
    url = new URL(config.baseUrl);
  } catch {
    throw fail("请填写完整的 API 地址");
  }
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
  ) {
    throw fail("远程 API 请使用 HTTPS；HTTP 仅支持本机模型服务");
  }
  if (url.username || url.password || url.search || url.hash)
    throw fail("API 地址不能包含用户凭证、查询参数或片段");

  const endpoint = `${config.baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}/models`;
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "GET",
      redirect: "error",
      headers: {
        ...(config.apiKey
          ? { Authorization: `Bearer ${config.apiKey}` }
          : {}),
      },
      signal: AbortSignal.timeout(
        Math.max(3000, Math.min(config.timeoutMs || 15000, 30000)),
      ),
    });
  } catch (error) {
    if (error instanceof Error && /abort|timeout/i.test(error.name))
      throw fail("连接超时，请检查 API 地址或网络设置", 502);
    throw fail("无法连接到模型服务，请检查 API 地址与网络设置", 502);
  }

  const body = await response.text();
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw fail(`模型列表接口返回非 JSON 内容（HTTP ${response.status}）`, 502);
  }
  if (!response.ok) {
    const detail = String(
      parsed?.error?.message || parsed?.message || "",
    ).slice(0, 300);
    const safe = config.apiKey
      ? detail.replaceAll(config.apiKey, "[已隐藏]")
      : detail;
    throw fail(
      `连接服务失败（HTTP ${response.status}）${safe ? `：${safe}` : ""}`,
      response.status === 401 || response.status === 403 ? 400 : 502,
    );
  }

  const rows = Array.isArray(parsed?.data)
    ? parsed.data
    : Array.isArray(parsed)
      ? parsed
      : [];
  const models: string[] = [
    ...new Set<string>(
      rows
        .map((item: any): string =>
          typeof item === "string"
            ? item
            : typeof item?.id === "string"
              ? item.id
              : "",
        )
        .map((id: string) => id.trim())
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

  return {
    ok: true,
    elapsedMs: Date.now() - started,
    models,
  };
}
