import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ModelConfig } from "../../../contracts/types.ts";
export async function transcribeApi(
  config: ModelConfig,
  input: { audioPath: string },
  signal?: AbortSignal,
) {
  const url = `${config.baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}/audio/transcriptions`;
  const started = Date.now();
  const form = new FormData();
  const bytes = await readFile(input.audioPath);
  form.append(
    "file",
    new Blob([bytes], { type: "audio/wav" }),
    path.basename(input.audioPath),
  );
  form.append("model", config.model);
  form.append("response_format", "json");
  let response: Response | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
          ...(config.apiKey
            ? { Authorization: `Bearer ${config.apiKey}` }
            : {}),
        },
        body: form,
        signal: AbortSignal.any([
          AbortSignal.timeout(
            Math.max(10000, Math.min(config.timeoutMs || 120000, 300000)),
          ),
          ...(signal ? [signal] : []),
        ]),
      });
      break;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
      throw error;
    }
  }
  if (!response) throw new Error("两次尝试均无法连接语音识别接口。");
  const body = await response.text();
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(
      `语音识别接口返回非 JSON 内容（HTTP ${response.status}）。`,
    );
  }
  if (!response.ok) {
    const detail = String(
      parsed?.error?.message || parsed?.message || "",
    ).slice(0, 350);
    const safe = config.apiKey
      ? detail.replaceAll(config.apiKey, "[已隐藏]")
      : detail;
    throw new Error(
      `语音识别接口请求失败（HTTP ${response.status}）${safe ? `：${safe}` : "。"}`,
    );
  }
  const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
  if (!text) throw new Error("语音识别接口没有返回文本。");
  return { text, elapsedMs: Date.now() - started, usage: parsed.usage || {} };
}
