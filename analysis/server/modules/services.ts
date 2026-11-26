import type {
  ComparisonReport,
  JsonObject,
  ModelConfig,
  ScriptVersionRecord,
  TranscriptVersion,
} from "../../contracts/types.ts";
import type { ComparisonStore } from "./research/comparison.ts";
import type { CreationStore } from "./creation/script.ts";

// HTTP consumes this application boundary, without importing its composition root.
export interface ApplicationServices {
  analysis: {
    submitAnalysis(body: Record<string, any>): {
      batchId: string;
      jobIds: string[];
    };
    submitTranscription(body: Record<string, any>): {
      batchId: string;
      jobIds: string[];
    };
    reviseTranscript(id: string, body: Record<string, any>): TranscriptVersion;
  };
  compareProject(
    store: ComparisonStore,
    projectId: string,
    goal: string,
    videoIds?: string[],
  ): Promise<ComparisonReport>;
  rewriteScript(
    store: CreationStore,
    baseId: string,
    ids: string[],
    instruction: string,
    signal?: AbortSignal,
  ): Promise<ScriptVersionRecord>;
  remixVideoScript(
    store: import("./creation/script.ts").VideoScriptStore,
    videoId: string,
    options: {
      topic: string;
      sellingPoints?: string;
      tone?: string;
      targetAudience?: string;
    },
    signal?: AbortSignal,
  ): Promise<any>;
  testCapability(
    config: ModelConfig,
    capability: string,
    dataDir: string,
  ): Promise<Record<string, any>>;
  listConnectionModels(
    config: Pick<ModelConfig, "baseUrl" | "apiKey" | "timeoutMs">,
  ): Promise<{
    ok: boolean;
    elapsedMs: number;
    models: string[];
  }>;
  testModelConnection(
    config: ModelConfig,
  ): Promise<{
    ok: boolean;
    imageSupported: boolean;
    model: string;
    elapsedMs: number;
    usage: JsonObject;
  }>;
}
