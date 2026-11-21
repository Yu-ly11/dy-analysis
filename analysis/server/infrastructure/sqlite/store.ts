import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { projectRoot } from "../../bootstrap/paths.ts";
import { ArtifactsRepository } from "./artifacts-repository.ts";
import { CatalogRepository } from "./catalog-repository.ts";
import { CreationRepository } from "./creation-repository.ts";
import { asObject, parse } from "./encoding.ts";
import { EvaluationRepository } from "./evaluation-repository.ts";
import { JobsRepository } from "./jobs-repository.ts";
import { migrateSchema } from "./migrations.ts";
import { ResearchRepository } from "./research-repository.ts";
import { SettingsRepository } from "./settings-repository.ts";

// Compatibility facade. Each repository owns SQL for one area; services consume narrow ports.
export class WorkbenchStore {
  deleteProject(id: string) {
    return this.research.deleteProject(id);
  }
  deletePromptTemplate(id: string) {
    return this.settings.deletePromptTemplate(id);
  }
  deleteRoleBinding(role: string) {
    return this.settings.deleteRoleBinding(role);
  }
  saveVideoScript(
    ...args: Parameters<CreationRepository["saveVideoScript"]>
  ): ReturnType<CreationRepository["saveVideoScript"]> {
    return this.creation.saveVideoScript(...args);
  }
  getVideoScript(
    ...args: Parameters<CreationRepository["getVideoScript"]>
  ): ReturnType<CreationRepository["getVideoScript"]> {
    return this.creation.getVideoScript(...args);
  }
  scriptsForVideo(
    ...args: Parameters<CreationRepository["scriptsForVideo"]>
  ): ReturnType<CreationRepository["scriptsForVideo"]> {
    return this.creation.scriptsForVideo(...args);
  }
  deleteVideoScript(
    ...args: Parameters<CreationRepository["deleteVideoScript"]>
  ): ReturnType<CreationRepository["deleteVideoScript"]> {
    return this.creation.deleteVideoScript(...args);
  }
  deleteBatch(
    ...args: Parameters<JobsRepository["deleteBatch"]>
  ): ReturnType<JobsRepository["deleteBatch"]> {
    return this.jobs.deleteBatch(...args);
  }
  deleteJob(
    ...args: Parameters<JobsRepository["deleteJob"]>
  ): ReturnType<JobsRepository["deleteJob"]> {
    return this.jobs.deleteJob(...args);
  }

  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly catalog: CatalogRepository;
  readonly jobs: JobsRepository;
  readonly settings: SettingsRepository;
  readonly artifacts: ArtifactsRepository;
  readonly research: ResearchRepository;
  readonly creation: CreationRepository;
  readonly evaluation: EvaluationRepository;
  constructor(
    dataDir = process.env.ANALYSIS_DATA_DIR || path.join(projectRoot, "data"),
  ) {
    this.dataDir = path.resolve(dataDir);
    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(path.join(this.dataDir, "media"), { recursive: true });
    this.db = new DatabaseSync(path.join(this.dataDir, "workbench.sqlite"));
    migrateSchema(this.db);
    this.catalog = new CatalogRepository(this, {});
    this.jobs = new JobsRepository(this, {
      getVideo: this.getVideo.bind(this),
      getTranscript: this.getTranscript.bind(this),
      getFullAnalysis: this.getFullAnalysis.bind(this),
    });
    this.settings = new SettingsRepository(this, {});
    this.artifacts = new ArtifactsRepository(this, {});
    this.research = new ResearchRepository(this, {
      getVideo: this.getVideo.bind(this),
    });
    this.creation = new CreationRepository(this, {});
    this.evaluation = new EvaluationRepository(this, {
      getVideo: this.getVideo.bind(this),
      getTranscript: this.getTranscript.bind(this),
      getFullAnalysis: this.getFullAnalysis.bind(this),
      getAnalysis: this.getAnalysis.bind(this),
    });
    this.migrateLegacyModelConfig();
  }
  private migrateLegacyModelConfig() {
    const legacy = this.getSetting("model") || {};
    if (!legacy.baseUrl) return;
    // 多个进程（API/任务worker/Agent worker）可能同时打开同一数据目录；
    // 用写事务串行化迁移，避免重复插入用途绑定。
    this.transaction(() => {
      const count = Number(
        (
          this.db
            .prepare("SELECT count(*) AS n FROM service_connections")
            .get() as any
        ).n,
      );
      if (count) return;
      const now = Date.now();
      const connectionId = randomUUID();
      this.db
        .prepare(
          "INSERT OR IGNORE INTO service_connections(id,name,base_url,protocol,timeout_ms,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          connectionId,
          "默认服务",
          String(legacy.baseUrl),
          "openai-compatible",
          Math.max(10000, Math.min(300000, Number(legacy.timeoutMs) || 90000)),
          now,
          now,
        );
      if (legacy.key) {
        const keys = asObject(this.getSetting("connection_keys"));
        keys[connectionId] = legacy.key;
        this.setSetting("connection_keys", keys);
      }
      const profileId = randomUUID();
      this.db
        .prepare(
          "INSERT INTO model_profiles(id,connection_id,name,model,capabilities,tested,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .run(
          profileId,
          connectionId,
          "图文分析",
          String(legacy.model || ""),
          JSON.stringify(["vision"]),
          JSON.stringify([]),
          JSON.stringify({}),
          now,
          now,
        );
      this.db
        .prepare(
          "INSERT OR IGNORE INTO role_bindings(role,kind,profile_id,config,updated_at) VALUES(?,?,?,?,?)",
        )
        .run("vision", "api", profileId, "{}", now);
      this.addEvent("settings.legacy_model_migrated", {});
    });
  }
  close() {
    this.db.close();
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  getSetting(key: string): any {
    const row = this.db
      .prepare("SELECT value FROM settings WHERE key=?")
      .get(key) as any;
    return row ? parse(row.value, null) : null;
  }
  setSetting(key: string, value: unknown) {
    this.db
      .prepare(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, JSON.stringify(value));
  }
  addEvent(type: string, payload: unknown) {
    const now = Date.now();
    const result = this.db
      .prepare("INSERT INTO events(type,payload,created_at) VALUES(?,?,?)")
      .run(type, JSON.stringify(payload), now);
    return {
      id: Number(result.lastInsertRowid),
      type,
      payload,
      createdAt: now,
    };
  }
  eventsSince(id: number, limit = 100) {
    return this.db
      .prepare("SELECT * FROM events WHERE id>? ORDER BY id LIMIT ?")
      .all(id, limit)
      .map((r: any) => ({
        id: r.id,
        type: r.type,
        payload: parse(r.payload),
        createdAt: r.created_at,
      }));
  }
  latestEventId() {
    return Number(
      (
        this.db
          .prepare("SELECT coalesce(max(id),0) AS id FROM events")
          .get() as any
      ).id,
    );
  }
  touchSource(
    ...args: Parameters<CatalogRepository["touchSource"]>
  ): ReturnType<CatalogRepository["touchSource"]> {
    return this.catalog.touchSource(...args);
  }
  sources(
    ...args: Parameters<CatalogRepository["sources"]>
  ): ReturnType<CatalogRepository["sources"]> {
    return this.catalog.sources(...args);
  }
  sync(
    ...args: Parameters<CatalogRepository["sync"]>
  ): ReturnType<CatalogRepository["sync"]> {
    return this.catalog.sync(...args);
  }
  upsertEntity(
    ...args: Parameters<CatalogRepository["upsertEntity"]>
  ): ReturnType<CatalogRepository["upsertEntity"]> {
    return this.catalog.upsertEntity(...args);
  }
  setLocalMedia(
    ...args: Parameters<CatalogRepository["setLocalMedia"]>
  ): ReturnType<CatalogRepository["setLocalMedia"]> {
    return this.catalog.setLocalMedia(...args);
  }
  hideVideos(
    ...args: Parameters<CatalogRepository["hideVideos"]>
  ): ReturnType<CatalogRepository["hideVideos"]> {
    return this.catalog.hideVideos(...args);
  }
  deleteVideos(
    ...args: Parameters<CatalogRepository["deleteVideos"]>
  ): ReturnType<CatalogRepository["deleteVideos"]> {
    return this.catalog.deleteVideos(...args);
  }
  setVideoMediaMetadata(
    ...args: Parameters<CatalogRepository["setVideoMediaMetadata"]>
  ): ReturnType<CatalogRepository["setVideoMediaMetadata"]> {
    return this.catalog.setVideoMediaMetadata(...args);
  }
  videoFromRow(
    ...args: Parameters<CatalogRepository["videoFromRow"]>
  ): ReturnType<CatalogRepository["videoFromRow"]> {
    return this.catalog.videoFromRow(...args);
  }
  getVideo(
    ...args: Parameters<CatalogRepository["getVideo"]>
  ): ReturnType<CatalogRepository["getVideo"]> {
    return this.catalog.getVideo(...args);
  }
  listVideos(
    ...args: Parameters<CatalogRepository["listVideos"]>
  ): ReturnType<CatalogRepository["listVideos"]> {
    return this.catalog.listVideos(...args);
  }
  collectionBatches(
    ...args: Parameters<CatalogRepository["collectionBatches"]>
  ): ReturnType<CatalogRepository["collectionBatches"]> {
    return this.catalog.collectionBatches(...args);
  }
  dashboard(
    ...args: Parameters<CatalogRepository["dashboard"]>
  ): ReturnType<CatalogRepository["dashboard"]> {
    return this.catalog.dashboard(...args);
  }
  requestMediaRefresh(
    ...args: Parameters<CatalogRepository["requestMediaRefresh"]>
  ): ReturnType<CatalogRepository["requestMediaRefresh"]> {
    return this.catalog.requestMediaRefresh(...args);
  }
  getMediaRefresh(
    ...args: Parameters<CatalogRepository["getMediaRefresh"]>
  ): ReturnType<CatalogRepository["getMediaRefresh"]> {
    return this.catalog.getMediaRefresh(...args);
  }
  pendingMediaRequests(
    ...args: Parameters<CatalogRepository["pendingMediaRequests"]>
  ): ReturnType<CatalogRepository["pendingMediaRequests"]> {
    return this.catalog.pendingMediaRequests(...args);
  }
  finishMediaRefresh(
    ...args: Parameters<CatalogRepository["finishMediaRefresh"]>
  ): ReturnType<CatalogRepository["finishMediaRefresh"]> {
    return this.catalog.finishMediaRefresh(...args);
  }
  createAnalysis(
    ...args: Parameters<JobsRepository["createAnalysis"]>
  ): ReturnType<JobsRepository["createAnalysis"]> {
    return this.jobs.createAnalysis(...args);
  }
  jobFromRow(
    ...args: Parameters<JobsRepository["jobFromRow"]>
  ): ReturnType<JobsRepository["jobFromRow"]> {
    return this.jobs.jobFromRow(...args);
  }
  getJob(
    ...args: Parameters<JobsRepository["getJob"]>
  ): ReturnType<JobsRepository["getJob"]> {
    return this.jobs.getJob(...args);
  }
  getBatch(
    ...args: Parameters<JobsRepository["getBatch"]>
  ): ReturnType<JobsRepository["getBatch"]> {
    return this.jobs.getBatch(...args);
  }
  batches(
    ...args: Parameters<JobsRepository["batches"]>
  ): ReturnType<JobsRepository["batches"]> {
    return this.jobs.batches(...args);
  }
  claimNextJob(
    ...args: Parameters<JobsRepository["claimNextJob"]>
  ): ReturnType<JobsRepository["claimNextJob"]> {
    return this.jobs.claimNextJob(...args);
  }
  updateJob(
    ...args: Parameters<JobsRepository["updateJob"]>
  ): ReturnType<JobsRepository["updateJob"]> {
    return this.jobs.updateJob(...args);
  }
  failJob(
    ...args: Parameters<JobsRepository["failJob"]>
  ): ReturnType<JobsRepository["failJob"]> {
    return this.jobs.failJob(...args);
  }
  retryJob(
    ...args: Parameters<JobsRepository["retryJob"]>
  ): ReturnType<JobsRepository["retryJob"]> {
    return this.jobs.retryJob(...args);
  }
  completeJob(
    ...args: Parameters<JobsRepository["completeJob"]>
  ): ReturnType<JobsRepository["completeJob"]> {
    return this.jobs.completeJob(...args);
  }
  analysisFromRow(
    ...args: Parameters<JobsRepository["analysisFromRow"]>
  ): ReturnType<JobsRepository["analysisFromRow"]> {
    return this.jobs.analysisFromRow(...args);
  }
  getAnalysis(
    ...args: Parameters<JobsRepository["getAnalysis"]>
  ): ReturnType<JobsRepository["getAnalysis"]> {
    return this.jobs.getAnalysis(...args);
  }
  analysesForVideo(
    ...args: Parameters<JobsRepository["analysesForVideo"]>
  ): ReturnType<JobsRepository["analysesForVideo"]> {
    return this.jobs.analysesForVideo(...args);
  }
  completeTranscriptJob(
    ...args: Parameters<JobsRepository["completeTranscriptJob"]>
  ): ReturnType<JobsRepository["completeTranscriptJob"]> {
    return this.jobs.completeTranscriptJob(...args);
  }
  completeFullJob(
    ...args: Parameters<JobsRepository["completeFullJob"]>
  ): ReturnType<JobsRepository["completeFullJob"]> {
    return this.jobs.completeFullJob(...args);
  }
  serviceConnections(
    ...args: Parameters<SettingsRepository["serviceConnections"]>
  ): ReturnType<SettingsRepository["serviceConnections"]> {
    return this.settings.serviceConnections(...args);
  }
  getServiceConnection(
    ...args: Parameters<SettingsRepository["getServiceConnection"]>
  ): ReturnType<SettingsRepository["getServiceConnection"]> {
    return this.settings.getServiceConnection(...args);
  }
  upsertServiceConnection(
    ...args: Parameters<SettingsRepository["upsertServiceConnection"]>
  ): ReturnType<SettingsRepository["upsertServiceConnection"]> {
    return this.settings.upsertServiceConnection(...args);
  }
  deleteServiceConnection(
    ...args: Parameters<SettingsRepository["deleteServiceConnection"]>
  ): ReturnType<SettingsRepository["deleteServiceConnection"]> {
    return this.settings.deleteServiceConnection(...args);
  }
  modelProfiles(
    ...args: Parameters<SettingsRepository["modelProfiles"]>
  ): ReturnType<SettingsRepository["modelProfiles"]> {
    return this.settings.modelProfiles(...args);
  }
  getModelProfile(
    ...args: Parameters<SettingsRepository["getModelProfile"]>
  ): ReturnType<SettingsRepository["getModelProfile"]> {
    return this.settings.getModelProfile(...args);
  }
  upsertModelProfile(
    ...args: Parameters<SettingsRepository["upsertModelProfile"]>
  ): ReturnType<SettingsRepository["upsertModelProfile"]> {
    return this.settings.upsertModelProfile(...args);
  }
  markProfileTested(
    ...args: Parameters<SettingsRepository["markProfileTested"]>
  ): ReturnType<SettingsRepository["markProfileTested"]> {
    return this.settings.markProfileTested(...args);
  }
  deleteModelProfile(
    ...args: Parameters<SettingsRepository["deleteModelProfile"]>
  ): ReturnType<SettingsRepository["deleteModelProfile"]> {
    return this.settings.deleteModelProfile(...args);
  }
  roleBindings(
    ...args: Parameters<SettingsRepository["roleBindings"]>
  ): ReturnType<SettingsRepository["roleBindings"]> {
    return this.settings.roleBindings(...args);
  }
  getRoleBinding(
    ...args: Parameters<SettingsRepository["getRoleBinding"]>
  ): ReturnType<SettingsRepository["getRoleBinding"]> {
    return this.settings.getRoleBinding(...args);
  }
  upsertRoleBinding(
    ...args: Parameters<SettingsRepository["upsertRoleBinding"]>
  ): ReturnType<SettingsRepository["upsertRoleBinding"]> {
    return this.settings.upsertRoleBinding(...args);
  }
  templateFromRow(
    ...args: Parameters<SettingsRepository["templateFromRow"]>
  ): ReturnType<SettingsRepository["templateFromRow"]> {
    return this.settings.templateFromRow(...args);
  }
  listPromptTemplates(
    ...args: Parameters<SettingsRepository["listPromptTemplates"]>
  ): ReturnType<SettingsRepository["listPromptTemplates"]> {
    return this.settings.listPromptTemplates(...args);
  }
  getPromptTemplate(
    ...args: Parameters<SettingsRepository["getPromptTemplate"]>
  ): ReturnType<SettingsRepository["getPromptTemplate"]> {
    return this.settings.getPromptTemplate(...args);
  }
  createPromptTemplate(
    ...args: Parameters<SettingsRepository["createPromptTemplate"]>
  ): ReturnType<SettingsRepository["createPromptTemplate"]> {
    return this.settings.createPromptTemplate(...args);
  }
  updatePromptTemplate(
    ...args: Parameters<SettingsRepository["updatePromptTemplate"]>
  ): ReturnType<SettingsRepository["updatePromptTemplate"]> {
    return this.settings.updatePromptTemplate(...args);
  }
  templateVersions(
    ...args: Parameters<SettingsRepository["templateVersions"]>
  ): ReturnType<SettingsRepository["templateVersions"]> {
    return this.settings.templateVersions(...args);
  }
  transcriptFromRow(
    ...args: Parameters<ArtifactsRepository["transcriptFromRow"]>
  ): ReturnType<ArtifactsRepository["transcriptFromRow"]> {
    return this.artifacts.transcriptFromRow(...args);
  }
  getTranscript(
    ...args: Parameters<ArtifactsRepository["getTranscript"]>
  ): ReturnType<ArtifactsRepository["getTranscript"]> {
    return this.artifacts.getTranscript(...args);
  }
  transcriptsForVideo(
    ...args: Parameters<ArtifactsRepository["transcriptsForVideo"]>
  ): ReturnType<ArtifactsRepository["transcriptsForVideo"]> {
    return this.artifacts.transcriptsForVideo(...args);
  }
  latestTranscript(
    ...args: Parameters<ArtifactsRepository["latestTranscript"]>
  ): ReturnType<ArtifactsRepository["latestTranscript"]> {
    return this.artifacts.latestTranscript(...args);
  }
  latestTranscripts(
    ...args: Parameters<ArtifactsRepository["latestTranscripts"]>
  ): ReturnType<ArtifactsRepository["latestTranscripts"]> {
    return this.artifacts.latestTranscripts(...args);
  }
  insertTranscriptVersion(
    ...args: Parameters<ArtifactsRepository["insertTranscriptVersion"]>
  ): ReturnType<ArtifactsRepository["insertTranscriptVersion"]> {
    return this.artifacts.insertTranscriptVersion(...args);
  }
  fullFromRow(
    ...args: Parameters<ArtifactsRepository["fullFromRow"]>
  ): ReturnType<ArtifactsRepository["fullFromRow"]> {
    return this.artifacts.fullFromRow(...args);
  }
  getFullAnalysis(
    ...args: Parameters<ArtifactsRepository["getFullAnalysis"]>
  ): ReturnType<ArtifactsRepository["getFullAnalysis"]> {
    return this.artifacts.getFullAnalysis(...args);
  }
  fullAnalysesForVideo(
    ...args: Parameters<ArtifactsRepository["fullAnalysesForVideo"]>
  ): ReturnType<ArtifactsRepository["fullAnalysesForVideo"]> {
    return this.artifacts.fullAnalysesForVideo(...args);
  }
  createProject(
    ...args: Parameters<ResearchRepository["createProject"]>
  ): ReturnType<ResearchRepository["createProject"]> {
    return this.research.createProject(...args);
  }
  projectFromRow(
    ...args: Parameters<ResearchRepository["projectFromRow"]>
  ): ReturnType<ResearchRepository["projectFromRow"]> {
    return this.research.projectFromRow(...args);
  }
  getProject(
    ...args: Parameters<ResearchRepository["getProject"]>
  ): ReturnType<ResearchRepository["getProject"]> {
    return this.research.getProject(...args);
  }
  listProjects(
    ...args: Parameters<ResearchRepository["listProjects"]>
  ): ReturnType<ResearchRepository["listProjects"]> {
    return this.research.listProjects(...args);
  }
  updateProject(
    ...args: Parameters<ResearchRepository["updateProject"]>
  ): ReturnType<ResearchRepository["updateProject"]> {
    return this.research.updateProject(...args);
  }
  addProjectMaterials(
    ...args: Parameters<ResearchRepository["addProjectMaterials"]>
  ): ReturnType<ResearchRepository["addProjectMaterials"]> {
    return this.research.addProjectMaterials(...args);
  }
  removeProjectMaterial(
    ...args: Parameters<ResearchRepository["removeProjectMaterial"]>
  ): ReturnType<ResearchRepository["removeProjectMaterial"]> {
    return this.research.removeProjectMaterial(...args);
  }
  projectMaterials(
    ...args: Parameters<ResearchRepository["projectMaterials"]>
  ): ReturnType<ResearchRepository["projectMaterials"]> {
    return this.research.projectMaterials(...args);
  }
  createRun(
    ...args: Parameters<ResearchRepository["createRun"]>
  ): ReturnType<ResearchRepository["createRun"]> {
    return this.research.createRun(...args);
  }
  runFromRow(
    ...args: Parameters<ResearchRepository["runFromRow"]>
  ): ReturnType<ResearchRepository["runFromRow"]> {
    return this.research.runFromRow(...args);
  }
  getRun(
    ...args: Parameters<ResearchRepository["getRun"]>
  ): ReturnType<ResearchRepository["getRun"]> {
    return this.research.getRun(...args);
  }
  runForProject(
    ...args: Parameters<ResearchRepository["runForProject"]>
  ): ReturnType<ResearchRepository["runForProject"]> {
    return this.research.runForProject(...args);
  }
  updateRun(
    ...args: Parameters<ResearchRepository["updateRun"]>
  ): ReturnType<ResearchRepository["updateRun"]> {
    return this.research.updateRun(...args);
  }
  claimNextRun(
    ...args: Parameters<ResearchRepository["claimNextRun"]>
  ): ReturnType<ResearchRepository["claimNextRun"]> {
    return this.research.claimNextRun(...args);
  }
  addRunMessage(
    ...args: Parameters<ResearchRepository["addRunMessage"]>
  ): ReturnType<ResearchRepository["addRunMessage"]> {
    return this.research.addRunMessage(...args);
  }
  runMessages(
    ...args: Parameters<ResearchRepository["runMessages"]>
  ): ReturnType<ResearchRepository["runMessages"]> {
    return this.research.runMessages(...args);
  }
  addToolCall(
    ...args: Parameters<ResearchRepository["addToolCall"]>
  ): ReturnType<ResearchRepository["addToolCall"]> {
    return this.research.addToolCall(...args);
  }
  updateToolCall(
    ...args: Parameters<ResearchRepository["updateToolCall"]>
  ): ReturnType<ResearchRepository["updateToolCall"]> {
    return this.research.updateToolCall(...args);
  }
  toolCallsForRun(
    ...args: Parameters<ResearchRepository["toolCallsForRun"]>
  ): ReturnType<ResearchRepository["toolCallsForRun"]> {
    return this.research.toolCallsForRun(...args);
  }
  insertComparison(
    ...args: Parameters<ResearchRepository["insertComparison"]>
  ): ReturnType<ResearchRepository["insertComparison"]> {
    return this.research.insertComparison(...args);
  }
  getComparison(
    ...args: Parameters<ResearchRepository["getComparison"]>
  ): ReturnType<ResearchRepository["getComparison"]> {
    return this.research.getComparison(...args);
  }
  comparisonsForProject(
    ...args: Parameters<ResearchRepository["comparisonsForProject"]>
  ): ReturnType<ResearchRepository["comparisonsForProject"]> {
    return this.research.comparisonsForProject(...args);
  }
  insertBrief(
    ...args: Parameters<CreationRepository["insertBrief"]>
  ): ReturnType<CreationRepository["insertBrief"]> {
    return this.creation.insertBrief(...args);
  }
  getBrief(
    ...args: Parameters<CreationRepository["getBrief"]>
  ): ReturnType<CreationRepository["getBrief"]> {
    return this.creation.getBrief(...args);
  }
  briefsForProject(
    ...args: Parameters<CreationRepository["briefsForProject"]>
  ): ReturnType<CreationRepository["briefsForProject"]> {
    return this.creation.briefsForProject(...args);
  }
  updateBriefStatus(
    ...args: Parameters<CreationRepository["updateBriefStatus"]>
  ): ReturnType<CreationRepository["updateBriefStatus"]> {
    return this.creation.updateBriefStatus(...args);
  }
  insertOutline(
    ...args: Parameters<CreationRepository["insertOutline"]>
  ): ReturnType<CreationRepository["insertOutline"]> {
    return this.creation.insertOutline(...args);
  }
  getOutline(
    ...args: Parameters<CreationRepository["getOutline"]>
  ): ReturnType<CreationRepository["getOutline"]> {
    return this.creation.getOutline(...args);
  }
  outlinesForProject(
    ...args: Parameters<CreationRepository["outlinesForProject"]>
  ): ReturnType<CreationRepository["outlinesForProject"]> {
    return this.creation.outlinesForProject(...args);
  }
  updateOutlineStatus(
    ...args: Parameters<CreationRepository["updateOutlineStatus"]>
  ): ReturnType<CreationRepository["updateOutlineStatus"]> {
    return this.creation.updateOutlineStatus(...args);
  }
  insertScriptVersion(
    ...args: Parameters<CreationRepository["insertScriptVersion"]>
  ): ReturnType<CreationRepository["insertScriptVersion"]> {
    return this.creation.insertScriptVersion(...args);
  }
  getScriptVersion(
    ...args: Parameters<CreationRepository["getScriptVersion"]>
  ): ReturnType<CreationRepository["getScriptVersion"]> {
    return this.creation.getScriptVersion(...args);
  }
  scriptVersionsForProject(
    ...args: Parameters<CreationRepository["scriptVersionsForProject"]>
  ): ReturnType<CreationRepository["scriptVersionsForProject"]> {
    return this.creation.scriptVersionsForProject(...args);
  }
  createEvaluationSample(
    ...args: Parameters<EvaluationRepository["createEvaluationSample"]>
  ): ReturnType<EvaluationRepository["createEvaluationSample"]> {
    return this.evaluation.createEvaluationSample(...args);
  }
  getEvaluationSample(
    ...args: Parameters<EvaluationRepository["getEvaluationSample"]>
  ): ReturnType<EvaluationRepository["getEvaluationSample"]> {
    return this.evaluation.getEvaluationSample(...args);
  }
  evaluationSamples(
    ...args: Parameters<EvaluationRepository["evaluationSamples"]>
  ): ReturnType<EvaluationRepository["evaluationSamples"]> {
    return this.evaluation.evaluationSamples(...args);
  }
  createEvaluationReview(
    ...args: Parameters<EvaluationRepository["createEvaluationReview"]>
  ): ReturnType<EvaluationRepository["createEvaluationReview"]> {
    return this.evaluation.createEvaluationReview(...args);
  }
  getEvaluationReview(
    ...args: Parameters<EvaluationRepository["getEvaluationReview"]>
  ): ReturnType<EvaluationRepository["getEvaluationReview"]> {
    return this.evaluation.getEvaluationReview(...args);
  }
  evaluationReviews(
    ...args: Parameters<EvaluationRepository["evaluationReviews"]>
  ): ReturnType<EvaluationRepository["evaluationReviews"]> {
    return this.evaluation.evaluationReviews(...args);
  }
  evaluationStats(
    ...args: Parameters<EvaluationRepository["evaluationStats"]>
  ): ReturnType<EvaluationRepository["evaluationStats"]> {
    return this.evaluation.evaluationStats(...args);
  }
}
export const openDatabase = (dataDir?: string) => new WorkbenchStore(dataDir);
