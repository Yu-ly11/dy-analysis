import type { JsonObject, ModelConfig } from "./types.ts";
export type CompletionClient = (
  config: ModelConfig,
  messages: unknown[],
  maxTokens: number,
  signal?: AbortSignal,
) => Promise<{ result: any; usage: JsonObject; model: string }>;
