import type { JobMode } from "../../contracts/types";
export type {
  EvaluationReview,
  JobMode,
  PromptTemplate,
  TranscriptSegment,
  TranscriptVersion,
} from "../../contracts/types";
export type VideoStatus =
  | "unanalysed"
  | "queued"
  | "running"
  | "completed"
  | "failed";
export type Video = {
  id: string;
  title: string;
  authorName: string;
  authorId?: string;
  coverUrl?: string;
  videoUrl?: string;
  playUri?: string;
  localMediaPath?: string | null;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  durationMs?: number;
  isImage?: boolean;
  collectedAt?: number;
  updatedAt?: number;
  batchId?: string;
  keyword?: string;
  status: VideoStatus;
  latestAnalysisId?: string;
  latestFullAnalysisId?: string | null;
  raw?: Record<string, unknown>;
};
export type VideoScript = {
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
  scenes: Array<{
    id: string;
    shotType?: string;
    画面: string;
    台词: string;
    字幕?: string;
    素材需求?: string;
    durationSec?: number;
  }>;
  createdAt: number;
};
export type Frame = { id: string; time: number; url: string };
export type Transcript = {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: { start: number; end: number; word: string }[];
};
export type Artifacts = {
  windowSeconds?: number;
  actualSeconds?: number;
  sourceDuration?: number;
  videoUrl?: string;
  openingUrl?: string;
  audioUrl?: string;
  frames?: Frame[];
  transcript?: Transcript[];
  missingAudio?: boolean;
  asrWarning?: string;
  stageTimings?: Record<string, number>;
};
export type Evidence = {
  id: string;
  time: number;
  kind: "visual" | "speech" | "text";
  title: string;
  description: string;
  observation?: string;
  mechanism?: string;
  frameIds: string[];
  transcriptIds: string[];
};
export type Report = {
  hookTypes: string[];
  headline: string;
  summary: string;
  evidence: Evidence[];
  hookSpans?: { start: number; end: number; evidenceIds: string[] }[];
  coordination: string;
  takeaways: string[];
  limitations: string[];
  transferablePatterns?: { text: string; evidenceIds: string[] }[];
};
export type Analysis = {
  id: string;
  videoId: string;
  jobId: string;
  version: number;
  model: string;
  promptVersion: string;
  report: Report;
  artifacts: Artifacts;
  usage?: Record<string, unknown>;
  createdAt: number;
  durationMs?: number;
};
export type Job = {
  windowSeconds: number;
  id: string;
  batchId: string;
  videoId: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: string;
  progress: number;
  artifacts: Artifacts & Record<string, unknown>;
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  updatedAt: number;
  attempt: number;
  analysisId?: string;
  video: Video;
  mode?: JobMode;
  parentJobId?: string | null;
  inputFingerprint?: string;
};
export type AnalysisBatch = {
  id: string;
  name: string;
  createdAt: number;
  status: string;
  total: number;
  completed: number;
  failed: number;
  jobs: Job[];
};
export type ModelSettings = {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  timeoutMs: number;
};
export type CollectionBatch = {
  id: string;
  label?: string;
  name?: string;
  keyword?: string;
  startedAt?: number;
  count?: number;
};
export type ConnectionSource = {
  id?: string;
  sourceId?: string;
  lastSeen?: number;
  lastSeenAt?: number;
  lastSyncAt?: number;
  name?: string;
  pending?: number;
};
export type Connection = {
  baseUrl: string;
  pairingToken: string;
  sources: ConnectionSource[];
  pendingMediaRequests: number;
};
export type Dashboard = {
  videoCount: number;
  authorCount: number;
  commentCount: number;
  counts: Record<VideoStatus, number>;
  collectionBatches: CollectionBatch[];
  connection: Partial<Connection>;
};
export type Page<T> = {
  items: T[];
  total: number;
  page: number;
  limit: number;
};
export type ServiceConnection = {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  timeoutMs: number;
  hasKey: boolean;
  createdAt: number;
  updatedAt: number;
};
export type ModelProfile = {
  id: string;
  connectionId: string;
  name: string;
  model: string;
  capabilities: string[];
  tested: string[];
  params: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
};
export type RoleBinding = {
  role: "asr" | "vision" | "agent" | "text";
  kind: "local" | "api";
  profileId: string | null;
  config: Record<string, unknown>;
  updatedAt: number;
};
export type FullSegment = {
  id: string;
  start?: number;
  end?: number;
  timingPrecision: "none" | "chunk" | "segment" | "word";
  role: string;
  observation: string;
  interpretation: string;
  frameRefs: string[];
  transcriptRefs: string[];
};
export type FullReport = {
  overview: { topic: string; contentType: string; organization: string };
  segments: FullSegment[];
  structureSummary: string;
  transitions: string[];
  ending: string;
  reusablePatterns: { text: string; segmentRefs: string[] }[];
  uncertainties: string[];
  observedRange?: { start: number; end: number; note?: string };
};
export type FullAnalysis = {
  id: string;
  videoId: string;
  jobId: string;
  version: number;
  model: string;
  promptVersion: string;
  report: FullReport;
  artifacts: Record<string, unknown>;
  usage?: Record<string, unknown>;
  transcriptVersionId: string | null;
  createdAt: number;
  durationMs?: number;
};
export type ResearchProject = {
  id: string;
  title: string;
  goal: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  videoCount?: number;
};
export type ProjectDetail = ResearchProject & {
  materials: { videoId: string; addedAt: number; video: Video | null }[];
  run: AgentRun | null;
  briefs: {
    id: string;
    version: number;
    content: Record<string, unknown>;
    status: string;
  }[];
  outlines: {
    id: string;
    version: number;
    briefId: string | null;
    content: Record<string, unknown>;
    status: string;
  }[];
  scripts: ScriptVersion[];
  comparisons: ComparisonReport[];
};
export type AgentRun = {
  id: string;
  projectId: string;
  status:
    | "queued"
    | "running"
    | "waiting_for_input"
    | "completed"
    | "partial"
    | "failed"
    | "cancelled";
  plan: { steps?: string[] };
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  rounds: number;
};
export type AgentRunDetail = AgentRun & {
  messages: {
    id: string;
    role: string;
    kind: string;
    content: Record<string, unknown>;
    createdAt: number;
  }[];
  toolCalls: {
    id: string;
    tool: string;
    inputSummary: Record<string, unknown>;
    outputSummary: Record<string, unknown>;
    status: string;
    error: string | null;
    startedAt: number;
    finishedAt: number | null;
  }[];
};
export type ComparisonReport = {
  id: string;
  projectId: string;
  title: string;
  version: number;
  report: Record<string, unknown>;
  sample: Record<string, unknown>;
  createdAt: number;
  durationMs: number;
};
export type ScriptVersion = {
  id: string;
  projectId: string;
  briefId: string | null;
  outlineId: string | null;
  version: number;
  source: "agent" | "user" | "patch";
  content: Record<string, unknown>;
  createdAt: number;
};
export type EvaluationSample = {
  id: string;
  videoId: string;
  kind: "hook" | "full" | "transcript";
  windowSeconds: number | null;
  reference: Record<string, unknown>;
  notes: string;
  heldOut: boolean;
  createdAt: number;
};
export type EvaluationStats = {
  total: number;
  heldOut: number;
  reviewed: number;
  verdicts: { support: number; doubt: number; error: number };
};
