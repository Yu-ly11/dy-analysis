import * as media from "../infrastructure/media/files.ts";
import type { WorkbenchStore } from "../infrastructure/sqlite/store.ts";
import { createAnalysisExecutor } from "../modules/analysis/executor.ts";
import { resolveRoleConfig } from "../modules/settings/service.ts";
import { analyzeFullVideo, analyzeHook } from "./analysis-models.ts";
import { runFullTranscription } from "./transcription.ts";
export function createAnalysisRuntime(
  store: WorkbenchStore,
  signal: AbortSignal,
  isStopping: () => boolean,
) {
  return createAnalysisExecutor({
    store,
    signal,
    isStopping,
    media,
    models: { analyzeHook, analyzeFullVideo },
    transcribe: runFullTranscription,
    configForRole: (role) => resolveRoleConfig(store, role).config,
  });
}
