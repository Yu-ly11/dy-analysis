export type SyncKind = "video" | "author" | "comment" | "batch";
export type JobStatus = "queued" | "running" | "completed" | "failed";
export type JobMode = "hook" | "transcript" | "full";
export type JsonObject = Record<string, any>;
export interface ModelConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}
export interface SyncChange {
  kind: SyncKind;
  id: string;
  revision: number;
  data: JsonObject;
}
export interface VideoRecord {
  id: string;
  title: string;
  authorName: string;
  authorId: string;
  coverUrl: string;
  videoUrl: string;
  playUri: string;
  localMediaPath: string | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  durationMs: number;
  isImage: boolean;
  collectedAt: number;
  updatedAt: number;
  batchId: string;
  keyword: string;
  status: "unanalysed" | JobStatus;
  latestAnalysisId: string | null;
  latestFullAnalysisId?: string | null;
  raw: JsonObject;
}
export interface VideoScriptRecord {
  id: string;
  videoId: string;
  title: string;
  topic: string;
  sellingPoints: string;
  tone: string;
  targetAudience: string;
  hookTechnique: string;
  coreAngle: string;
  estimatedDurationSec: number;
  scenes: JsonObject[];
  createdAt: number;
}
export interface JobRecord {
  windowSeconds: number;
  id: string;
  batchId: string;
  videoId: string;
  status: JobStatus;
  stage: string;
  progress: number;
  artifacts: JsonObject;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
  leaseUntil: number | null;
  attempt: number;
  analysisId: string | null;
  video?: VideoRecord | null;
  mode: JobMode;
  parentJobId: string | null;
  inputFingerprint: string;
}
export interface AnalysisRecord {
  id: string;
  videoId: string;
  jobId: string;
  version: number;
  model: string;
  promptVersion: string;
  report: JsonObject;
  artifacts: JsonObject;
  usage: JsonObject;
  createdAt: number;
  durationMs: number;
}
export interface CompleteJobInput {
  model: string;
  promptVersion: string;
  report: JsonObject;
  artifacts?: JsonObject;
  usage?: JsonObject;
  durationMs?: number;
}

// ── 下一版：三层模型配置 ──────────────────────────────────────────────
export interface ServiceConnection {
  id: string;
  name: string;
  baseUrl: string;
  protocol: "openai-compatible";
  timeoutMs: number;
  hasKey: boolean;
  createdAt: number;
  updatedAt: number;
}
export type ModelCapability = "vision" | "asr" | "agent" | "text";
export interface ModelProfile {
  id: string;
  connectionId: string;
  name: string;
  model: string;
  capabilities: ModelCapability[];
  tested: ModelCapability[];
  params: JsonObject;
  createdAt: number;
  updatedAt: number;
}
export interface RoleBinding {
  role: "asr" | "vision" | "agent" | "text";
  kind: "local" | "api";
  profileId: string | null; // api 时使用的模型配置
  config: JsonObject; // local 时的本地参数（如语言）
  updatedAt: number;
}

// ── 下一版：转写版本 ─────────────────────────────────────────────────
export type TranscriptTiming = "none" | "chunk" | "segment" | "word";
export interface TranscriptSegment {
  id: string;
  start?: number;
  end?: number;
  text: string;
  words?: { start: number; end: number; word: string }[];
}
export interface TranscriptVersion {
  id: string;
  videoId: string;
  mediaVersion: string | null;
  version: number;
  source: "local_asr" | "api_asr" | "human_revision";
  parentVersionId: string | null;
  text: string;
  segments: TranscriptSegment[];
  timing: TranscriptTiming;
  timingSource: string | null;
  language: string | null;
  providerConfigSnapshot: JsonObject;
  createdAt: number;
  editedAt: number;
}

// ── 下一版：全片分析 ─────────────────────────────────────────────────
export interface FullAnalysisRecord {
  id: string;
  videoId: string;
  jobId: string;
  version: number;
  model: string;
  promptVersion: string;
  report: JsonObject;
  artifacts: JsonObject;
  usage: JsonObject;
  transcriptVersionId: string | null;
  createdAt: number;
  durationMs: number;
}

// ── 下一版：研究项目与 Agent ─────────────────────────────────────────
export type RunStatus =
  | "queued"
  | "running"
  | "waiting_for_input"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";
export interface AgentRun {
  id: string;
  projectId: string;
  status: RunStatus;
  plan: JsonObject;
  systemVersion: string;
  userTemplateVersion: number | null;
  promptSnapshot: JsonObject;
  variables: JsonObject;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  rounds: number;
  leaseUntil: number | null;
  attempt: number;
}
export interface AgentMessage {
  id: string;
  runId: string;
  role: "user" | "assistant" | "system";
  kind: "chat" | "plan" | "proposal" | "notice";
  content: JsonObject;
  createdAt: number;
}
export interface ToolCallRecord {
  id: string;
  runId: string;
  messageId: string | null;
  tool: string;
  inputSummary: JsonObject;
  outputSummary: JsonObject;
  status: "running" | "completed" | "failed" | "waiting";
  productRefs: JsonObject;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}
export interface ComparisonReport {
  id: string;
  projectId: string;
  title: string;
  version: number;
  report: JsonObject;
  sample: JsonObject;
  createdAt: number;
  durationMs: number;
}
export interface CreativeBrief {
  id: string;
  projectId: string;
  version: number;
  content: JsonObject;
  status: "proposed" | "confirmed" | "superseded";
  createdAt: number;
}
export interface Outline {
  id: string;
  projectId: string;
  briefId: string | null;
  version: number;
  content: JsonObject;
  status: "proposed" | "confirmed" | "superseded";
  createdAt: number;
}
export interface ScriptVersionRecord {
  id: string;
  projectId: string;
  briefId: string | null;
  outlineId: string | null;
  version: number;
  source: "agent" | "user" | "patch";
  content: JsonObject;
  createdAt: number;
}
export interface PromptTemplate {
  id: string;
  kind: "system" | "user";
  name: string;
  text: string;
  currentVersion: number;
  createdAt: number;
  updatedAt: number;
}
export interface PromptTemplateVersion {
  id: string;
  templateId: string;
  version: number;
  text: string;
  createdAt: number;
}
export interface EvaluationSample {
  id: string;
  videoId: string;
  kind: "hook" | "full" | "transcript";
  windowSeconds: number | null;
  reference: JsonObject;
  notes: string;
  heldOut: boolean;
  createdAt: number;
}
export interface EvaluationReview {
  id: string;
  sampleId: string;
  analysisId: string;
  verdict: "support" | "doubt" | "error";
  reason: string;
  createdAt: number;
}
