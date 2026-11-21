import type {
  AgentMessage,
  AgentRun,
  AnalysisRecord,
  ComparisonReport,
  CompleteJobInput,
  CreativeBrief,
  EvaluationReview,
  EvaluationSample,
  FullAnalysisRecord,
  JobMode,
  JobRecord,
  JsonObject,
  ModelProfile,
  Outline,
  PromptTemplate,
  PromptTemplateVersion,
  RoleBinding,
  ScriptVersionRecord,
  ServiceConnection,
  SyncChange,
  TranscriptVersion,
  VideoRecord,
} from "./types.ts";

// Storage capabilities consumed by application modules, independent of SQLite.
export interface StoragePort {
  readonly dataDir: string;
  getSetting(key: string): any;
  setSetting(key: string, value: unknown): void;
  addEvent(
    type: string,
    payload: unknown,
  ): { id: number; type: string; payload: unknown; createdAt: number };
  transaction<T>(work: () => T): T;
  eventsSince(
    id: number,
    limit?: number,
  ): { id: any; type: any; payload: any; createdAt: any }[];
  latestEventId(): number;
  getTranscript(id: string): TranscriptVersion | null;
  transcriptsForVideo(videoId: string): TranscriptVersion[];
  latestTranscript(videoId: string): TranscriptVersion | null;
  latestTranscripts(): TranscriptVersion[];
  insertTranscriptVersion(
    videoId: string,
    input: {
      mediaVersion: string | null;
      source: TranscriptVersion["source"];
      parentVersionId?: string | null;
      text: string;
      segments?: TranscriptVersion["segments"];
      timing: TranscriptVersion["timing"];
      timingSource?: string | null;
      language?: string | null;
      providerConfigSnapshot?: JsonObject;
    },
  ): TranscriptVersion;
  getFullAnalysis(id: string): FullAnalysisRecord | null;
  fullAnalysesForVideo(id: string): FullAnalysisRecord[];
  touchSource(sourceId: string, info?: JsonObject): void;
  sources(): {
    id: any;
    name: any;
    lastSeen: any;
    lastSyncAt: any;
    pendingCount: any;
    extensionVersion: any;
    online: boolean;
  }[];
  sync(
    sourceId: string,
    changes: SyncChange[],
  ): {
    accepted: { kind: string; id: string; revision: number }[];
    updated: number;
    ignored: number;
  };
  upsertEntity(kind: string, id: string, input: JsonObject): void;
  setLocalMedia(videoId: string, relativePath: string): void;
  hideVideos(ids: string[], restore?: boolean): { ok: boolean; count: number };
  deleteVideos(ids: string[]): { ok: boolean; count: number };
  setVideoMediaMetadata(
    videoId: string,
    metadata: { durationMs?: number; coverUrl?: string },
  ): void;
  getVideo(id: string): VideoRecord | null;
  listVideos(query?: {
    search?: string;
    status?: string;
    batchId?: string;
    sort?: string;
    page?: number;
    limit?: number;
  }): { items: VideoRecord[]; total: number; page: number; limit: number };
  collectionBatches(): {
    id: any;
    name: any;
    keyword: any;
    createdAt: any;
    videoCount: any;
  }[];
  dashboard(): {
    videoCount: number;
    authorCount: any;
    commentCount: any;
    counts: Record<string, number>;
    collectionBatches: {
      id: any;
      name: any;
      keyword: any;
      createdAt: any;
      videoCount: any;
    }[];
    connection: {
      sources: {
        id: any;
        name: any;
        lastSeen: any;
        lastSyncAt: any;
        pendingCount: any;
        extensionVersion: any;
        online: boolean;
      }[];
    };
  };
  requestMediaRefresh(videoId: string): {
    id: any;
    videoId: string;
    status: any;
    createdAt: any;
  };
  getMediaRefresh(id: string): any;
  pendingMediaRequests(): { id: any; videoId: any; createdAt: any }[];
  finishMediaRefresh(
    id: string,
    result: { ok: boolean; record?: JsonObject; error?: string },
  ): boolean;
  insertBrief(
    projectId: string,
    content: JsonObject,
    status?: "proposed" | "confirmed",
  ): CreativeBrief;
  getBrief(id: string): CreativeBrief | null;
  briefsForProject(projectId: string): CreativeBrief[];
  updateBriefStatus(id: string, status: string): void;
  insertOutline(
    projectId: string,
    briefId: string | null,
    content: JsonObject,
    status?: "proposed" | "confirmed",
  ): Outline;
  getOutline(id: string): Outline | null;
  outlinesForProject(projectId: string): Outline[];
  updateOutlineStatus(id: string, status: string): void;
  insertScriptVersion(
    projectId: string,
    content: JsonObject,
    source: "agent" | "user" | "patch",
    briefId?: string | null,
    outlineId?: string | null,
  ): ScriptVersionRecord;
  getScriptVersion(id: string): ScriptVersionRecord | null;
  scriptVersionsForProject(projectId: string): ScriptVersionRecord[];
  createEvaluationSample(
    videoId: string,
    kind: string,
    reference: JsonObject,
    options?: {
      windowSeconds?: number | null;
      notes?: string;
      heldOut?: boolean;
    },
  ): EvaluationSample;
  getEvaluationSample(id: string): EvaluationSample | null;
  evaluationSamples(): EvaluationSample[];
  createEvaluationReview(
    sampleId: string,
    analysisId: string,
    verdict: "support" | "doubt" | "error",
    reason: string,
  ): EvaluationReview;
  getEvaluationReview(id: string): EvaluationReview | null;
  evaluationReviews(sampleId: string): EvaluationReview[];
  evaluationStats(): {
    total: number;
    heldOut: number;
    reviewed: number;
    verdicts: Record<string, number>;
  };
  createAnalysis(
    videoIds: string[],
    windowSeconds?: number,
    mode?: JobMode,
    options?: { engine?: "local" | "api" },
  ): {
    batchId: `${string}-${string}-${string}-${string}-${string}`;
    jobIds: `${string}-${string}-${string}-${string}-${string}`[];
    mode: JobMode;
  };
  getJob(id: string): JobRecord | null;
  getBatch(id: string): any;
  batches(): any[];
  claimNextJob(leaseMs?: number): JobRecord | null;
  updateJob(
    id: string,
    update: {
      stage?: string;
      progress?: number;
      artifacts?: JsonObject;
      leaseUntil?: number;
    },
    expectedAttempt?: number,
  ): boolean;
  failJob(id: string, error: string, expectedAttempt?: number): boolean;
  retryJob(id: string): JobRecord | null;
  completeJob(
    id: string,
    input: CompleteJobInput,
    expectedAttempt?: number,
  ): AnalysisRecord;
  getAnalysis(id: string): AnalysisRecord | null;
  analysesForVideo(id: string): AnalysisRecord[];
  completeTranscriptJob(
    id: string,
    input: { transcriptId: string },
    expectedAttempt?: number,
  ): TranscriptVersion;
  completeFullJob(
    id: string,
    input: CompleteJobInput & { transcriptVersionId: string | null },
    expectedAttempt?: number,
  ): FullAnalysisRecord;
  createProject(title: string, goal?: string): any;
  getProject(id: string): any;
  listProjects(): {
    videoCount: number;
    id: any;
    title: any;
    goal: any;
    status: any;
    createdAt: any;
    updatedAt: any;
  }[];
  updateProject(
    id: string,
    input: { title?: string; goal?: string; status?: string },
  ): any;
  addProjectMaterials(
    projectId: string,
    videoIds: string[],
  ): { ok: boolean; added: number };
  removeProjectMaterial(projectId: string, videoId: string): void;
  projectMaterials(
    projectId: string,
  ): { videoId: any; addedAt: any; video: VideoRecord | null }[];
  createRun(
    projectId: string,
    input: {
      goal?: string;
      templateId?: string | null;
      systemVersion: string;
      userTemplateVersion?: number | null;
      promptSnapshot: JsonObject;
      variables: JsonObject;
    },
  ): AgentRun;
  getRun(id: string): AgentRun | null;
  runForProject(projectId: string): AgentRun | null;
  updateRun(
    id: string,
    update: {
      status?: string;
      plan?: JsonObject;
      error?: string | null;
      leaseUntil?: number | null;
      rounds?: number;
    },
  ): boolean;
  claimNextRun(leaseMs?: number): AgentRun | null;
  addRunMessage(
    runId: string,
    message: {
      role: "user" | "assistant" | "system";
      kind: "chat" | "plan" | "proposal" | "notice";
      content: JsonObject;
    },
  ): AgentMessage;
  runMessages(runId: string): AgentMessage[];
  addToolCall(
    runId: string,
    call: {
      messageId?: string | null;
      tool: string;
      inputSummary: JsonObject;
      status?: string;
    },
  ): `${string}-${string}-${string}-${string}-${string}`;
  updateToolCall(
    id: string,
    update: {
      status: string;
      outputSummary?: JsonObject;
      productRefs?: JsonObject;
      error?: string | null;
    },
  ): void;
  toolCallsForRun(runId: string): {
    id: any;
    runId: any;
    messageId: any;
    tool: any;
    inputSummary: any;
    outputSummary: any;
    status: any;
    productRefs: any;
    error: any;
    startedAt: any;
    finishedAt: any;
  }[];
  insertComparison(
    projectId: string,
    title: string,
    report: JsonObject,
    sample: JsonObject,
    durationMs?: number,
  ): ComparisonReport;
  getComparison(id: string): ComparisonReport | null;
  comparisonsForProject(projectId: string): ComparisonReport[];
  serviceConnections(): ServiceConnection[];
  getServiceConnection(id: string): ServiceConnection | null;
  upsertServiceConnection(input: {
    id?: string;
    name: string;
    baseUrl: string;
    timeoutMs?: number;
  }): ServiceConnection;
  deleteServiceConnection(id: string): void;
  modelProfiles(): ModelProfile[];
  getModelProfile(id: string): ModelProfile | null;
  upsertModelProfile(input: {
    id?: string;
    connectionId: string;
    name: string;
    model: string;
    capabilities?: string[];
    params?: JsonObject;
  }): ModelProfile;
  markProfileTested(id: string, capability: string): void;
  deleteModelProfile(id: string): void;
  roleBindings(): RoleBinding[];
  getRoleBinding(role: string): RoleBinding | null;
  upsertRoleBinding(
    role: string,
    input: {
      kind: "local" | "api";
      profileId?: string | null;
      config?: JsonObject;
    },
  ): void;
  listPromptTemplates(kind?: string): PromptTemplate[];
  getPromptTemplate(id: string): PromptTemplate | null;
  createPromptTemplate(
    kind: "system" | "user",
    name: string,
    text: string,
  ): PromptTemplate;
  updatePromptTemplate(
    id: string,
    input: { name?: string; text?: string },
  ): PromptTemplate;
  templateVersions(id: string): PromptTemplateVersion[];
  deleteProject(id: string): void;
  deletePromptTemplate(id: string): void;
  deleteRoleBinding(role: string): void;
  saveVideoScript(input: {
    videoId: string;
    title: string;
    topic: string;
    sellingPoints?: string;
    tone?: string;
    targetAudience?: string;
    hookTechnique?: string;
    coreAngle?: string;
    estimatedDurationSec?: number;
    scenes: any[];
  }): any;
  getVideoScript(id: string): any;
  scriptsForVideo(videoId: string): any[];
  deleteVideoScript(id: string): void;
  deleteBatch(batchId: string): { ok: boolean };
  deleteJob(jobId: string): { ok: boolean };
}
