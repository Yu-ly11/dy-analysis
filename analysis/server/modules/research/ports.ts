import type { StoragePort } from "../../../contracts/storage.ts";
export type ResearchStore =
  import("../settings/service.ts").ResolveRoleConfigStore &
    import("../creation/script.ts").CreationStore &
    import("./comparison.ts").ComparisonStore &
    Pick<
      StoragePort,
      | "addRunMessage"
      | "addToolCall"
      | "analysesForVideo"
      | "briefsForProject"
      | "comparisonsForProject"
      | "getTranscript"
      | "insertTranscriptVersion"
      | "createAnalysis"
      | "createPromptTemplate"
      | "fullAnalysesForVideo"
      | "getJob"
      | "getProject"
      | "getRun"
      | "getScriptVersion"
      | "getVideo"
      | "insertBrief"
      | "insertOutline"
      | "insertScriptVersion"
      | "latestTranscript"
      | "listPromptTemplates"
      | "outlinesForProject"
      | "projectMaterials"
      | "runMessages"
      | "scriptVersionsForProject"
      | "toolCallsForRun"
      | "transcriptsForVideo"
      | "updateRun"
      | "updateToolCall"
    >;
