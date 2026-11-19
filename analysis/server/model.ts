// Compatibility exports; composition and rules are maintained separately.
export type * from "../contracts/analysis.ts";
export {
  analyzeFullVideo,
  analyzeHook,
  observeFullWindow,
} from "./bootstrap/analysis-models.ts";
export { transcribeApi } from "./infrastructure/models/asr-api.ts";
export { completion } from "./infrastructure/models/chat-client.ts";
export { testModelConnection } from "./infrastructure/models/probe.ts";
export {
  FULL_PROMPT_VERSION,
  validateFullReport,
} from "./modules/analysis/full.ts";
export {
  PROMPT_VERSION,
  normalizeReport,
  validateReport,
} from "./modules/analysis/hook.ts";
