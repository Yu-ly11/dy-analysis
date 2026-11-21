import { completion } from "../infrastructure/models/chat-client.ts";
import { createScriptService } from "../modules/creation/script.ts";
import { createComparisonService } from "../modules/research/comparison.ts";
import { resolveRoleConfig } from "../modules/settings/service.ts";
export const { rewriteScript, remixVideoScript } = createScriptService(
  completion,
  (store) => resolveRoleConfig(store, "agent").config,
);
export const { compareProject } = createComparisonService(
  completion,
  (store) => resolveRoleConfig(store, "agent").config,
);
