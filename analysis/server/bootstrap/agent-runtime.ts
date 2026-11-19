import { completion } from "../infrastructure/models/chat-client.ts";
import { createAnalysisService } from "../modules/analysis/service.ts";
import { createAgentRunner } from "../modules/research/agent.ts";
import { resolveRoleConfig } from "../modules/settings/service.ts";
import { compareProject, rewriteScript } from "./creation-services.ts";
export const { executeAgentRun } = createAgentRunner({
  completion,
  rewriteScript,
  compareProject,
  submitAnalysis: (store, body) =>
    createAnalysisService(
      store,
      (role) => resolveRoleConfig(store, role).config,
    ).submitAnalysis(body),
  submitTranscription: (store, body) =>
    createAnalysisService(
      store,
      (role) => resolveRoleConfig(store, role).config,
    ).submitTranscription(body),
  configForRole: (store) => resolveRoleConfig(store, "agent").config,
});
