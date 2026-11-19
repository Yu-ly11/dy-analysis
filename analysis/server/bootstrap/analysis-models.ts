import { completion } from "../infrastructure/models/chat-client.ts";
import { createFullAnalyzer } from "../modules/analysis/full.ts";
import { createHookAnalyzer } from "../modules/analysis/hook.ts";
export const analyzeHook = createHookAnalyzer(completion);
export const { analyzeFullVideo, observeFullWindow } =
  createFullAnalyzer(completion);
