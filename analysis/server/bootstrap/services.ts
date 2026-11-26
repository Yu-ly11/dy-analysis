import type { ApplicationServices } from "../modules/services.ts";
import type { StoragePort } from "../../contracts/storage.ts";
import {
  listConnectionModels,
  testCapability,
} from "../infrastructure/models/capabilities.ts";
import { testModelConnection } from "../infrastructure/models/probe.ts";
import { createAnalysisService } from "../modules/analysis/service.ts";
import { resolveRoleConfig } from "../modules/settings/service.ts";
import { compareProject, remixVideoScript, rewriteScript } from "./creation-services.ts";
export function createServices(store: StoragePort): ApplicationServices {
  return {
    listConnectionModels,
    testCapability,
    testModelConnection,
    analysis: createAnalysisService(
      store,
      (role) => resolveRoleConfig(store, role).config,
    ),
    compareProject,
    rewriteScript,
    remixVideoScript,
  };
}
