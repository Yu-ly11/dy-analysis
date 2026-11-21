import type { ModelConfig } from "../../../contracts/types.ts";
export type { CompletionClient } from "../../../contracts/models.ts";
function configured(config: ModelConfig) {
  if (!config.baseUrl || !config.model)
    throw new Error("请先在模型设置中填写 API 地址与模型名称。");
  const url = new URL(config.baseUrl);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
  ) {
    throw new Error("模型接口须使用 HTTPS，本机模型可使用 localhost HTTP。");
  }
  if (url.username || url.password || url.search || url.hash)
    throw new Error("API 地址不能包含用户凭证、查询参数或片段。");
  return `${config.baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}/chat/completions`;
}

function tryRecoverTruncatedJson(clean: string): any {
  // 尝试补充常见截断缺失的闭合引号与括号
  const candidates = [
    clean + '"}',
    clean + '"}}',
    clean + '"]}',
    clean + '}',
    clean + '}}',
    clean + '"]}}',
  ];
  for (const cand of candidates) {
    try {
      return JSON.parse(cand);
    } catch {}
  }
  // 提取 Agent 控制 JSON 中被截断的 message 字段
  const match = clean.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)/s);
  if (match) {
    let unescaped = match[1];
    try {
      unescaped = JSON.parse(`"${unescaped}"`);
    } catch {
      unescaped = unescaped.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    }
    return {
      message:
        unescaped +
        "\n\n*(注：内容达到模型单次输出上限已被截断，已为您展示已生成部分)*",
      tool: null,
      plan: null,
    };
  }
  return null;
}

export async function completion(
  config: ModelConfig,
  messages: unknown[],
  maxTokens: number,
  signal?: AbortSignal,
) {
  const url = configured(config);
  // SiliconFlow documents this optional switch for its reasoning-capable models.
  // Limit the adapter to the verified provider/model family; do not send private
  // extension parameters to arbitrary OpenAI-compatible services.
  const providerOptions =
    new URL(url).hostname === "api.siliconflow.cn" &&
    /^Qwen\/Qwen3/i.test(config.model)
      ? { enable_thinking: false }
      : {};
  let response: Response | undefined;
  let connectionError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(config.apiKey
            ? { Authorization: `Bearer ${config.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          ...providerOptions,
        }),
        signal: AbortSignal.any([
          AbortSignal.timeout(
            Math.max(1000, Math.min(config.timeoutMs || 150000, 300000)),
          ),
          ...(signal ? [signal] : []),
        ]),
      });
      break;
    } catch (error) {
      connectionError = error;
      if (signal?.aborted) throw error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
    }
  }
  if (!response) {
    if (
      connectionError instanceof Error &&
      /abort|timeout/i.test(connectionError.name)
    )
      throw new Error("模型请求超时，请检查服务速度或调大模型请求超时。");
    throw new Error(
      "两次尝试均无法连接模型接口，请检查 API 地址、网络与本机代理设置。",
    );
  }
  const body = await response.text();
  if (body.length > 2_000_000)
    throw new Error(
      "模型返回内容过大，请检查接口是否为 Chat Completions 接口。",
    );
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`模型接口返回非 JSON 内容（HTTP ${response.status}）。`);
  }
  if (!response.ok) {
    const detail = String(
      parsed?.error?.message || parsed?.message || "",
    ).slice(0, 350);
    const safe = config.apiKey
      ? detail.replaceAll(config.apiKey, "[已隐藏]")
      : detail;
    throw new Error(
      `模型接口请求失败（HTTP ${response.status}）${safe ? `：${safe}` : "。"}`,
    );
  }
  const choice = parsed.choices?.[0];
  const isLengthTruncated = choice?.finish_reason === "length";
  const content = choice?.message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((x: any) => x.type === "text")
            .map((x: any) => x.text)
            .join("\n")
        : "";
  if (!text) {
    if (isLengthTruncated)
      throw new Error("模型输出被长度限制截断，请更换模型或缩短输出后重试。");
    throw new Error(
      "模型没有返回分析文本，请确认配置的模型支持图文输入和 Chat Completions。",
    );
  }
  const clean = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let result: any;
  try {
    result = JSON.parse(clean);
  } catch {
    const recovered = tryRecoverTruncatedJson(clean);
    if (recovered) {
      result = recovered;
    } else if (isLengthTruncated) {
      throw new Error("模型输出被长度限制截断，请更换模型或缩短输出后重试。");
    } else {
      throw new Error("模型返回的分析不符合 JSON 格式，未保存为成功报告。");
    }
  }
  return {
    result,
    usage: parsed.usage || {},
    model: String(parsed.model || config.model),
  };
}
