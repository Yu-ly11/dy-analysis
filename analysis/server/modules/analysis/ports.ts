import type { StoragePort } from "../../../contracts/storage.ts";
import type { ModelConfig } from "../../../contracts/types.ts";
import type { MediaPort } from "../../../contracts/media.ts";
import type { createFullAnalyzer } from "./full.ts";
import type { createHookAnalyzer } from "./hook.ts";
import type { createTranscriptionService } from "./transcript.ts";
export interface AnalysisExecutionPorts {
  store: Pick<
    StoragePort,
    | "completeFullJob"
    | "completeJob"
    | "completeTranscriptJob"
    | "dataDir"
    | "failJob"
    | "getMediaRefresh"
    | "insertTranscriptVersion"
    | "getRoleBinding"
    | "getVideo"
    | "latestTranscript"
    | "requestMediaRefresh"
    | "setVideoMediaMetadata"
    | "updateJob"
  >;
  media: Pick<
    MediaPort,
    | "acquireVideo"
    | "probeVideo"
    | "extractFramesAt"
    | "extractOpening"
    | "mediaVersionOf"
    | "mediaUrl"
    | "transcribeCached"
  >;
  models: {
    analyzeHook: ReturnType<typeof createHookAnalyzer>;
    analyzeFullVideo: ReturnType<typeof createFullAnalyzer>["analyzeFullVideo"];
  };
  configForRole(role: "vision" | "asr"): ModelConfig;
  transcribe: ReturnType<
    typeof createTranscriptionService
  >["runFullTranscription"];
  signal: AbortSignal;
  isStopping(): boolean;
}
