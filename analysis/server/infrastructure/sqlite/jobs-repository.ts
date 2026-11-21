import { randomUUID } from "node:crypto";
import type { StoragePort } from "../../../contracts/storage.ts";
import type {
  AnalysisRecord,
  CompleteJobInput,
  FullAnalysisRecord,
  JobMode,
  JobRecord,
  JsonObject,
  TranscriptVersion,
} from "../../../contracts/types.ts";
import { validateWindowSeconds } from "../../modules/analysis/window.ts";
import type { StoreContext } from "./context.ts";
import { jobFingerprint, parse } from "./encoding.ts";

export class JobsRepository {
  readonly context: StoreContext;
  readonly dependencies: Pick<
    StoragePort,
    "getVideo" | "getTranscript" | "getFullAnalysis"
  >;
  constructor(
    context: StoreContext,
    dependencies: Pick<
      StoragePort,
      "getVideo" | "getTranscript" | "getFullAnalysis"
    >,
  ) {
    this.context = context;
    this.dependencies = dependencies;
  }
  createAnalysis(
    videoIds: string[],
    windowSeconds = 5,
    mode: JobMode = "hook",
    options: { engine?: "local" | "api" } = {},
  ) {
    validateWindowSeconds(windowSeconds);
    return this.context.transaction(() => {
      const ids = [...new Set(videoIds)];
      if (!ids.length || ids.length > 100)
        throw Object.assign(new Error("每批请选择 1–100 条视频"), {
          status: 400,
        });
      for (const id of ids) {
        const video = this.dependencies.getVideo(id);
        if (!video)
          throw Object.assign(new Error(`视频不存在：${id}`), { status: 404 });
        if (
          this.context.db
            .prepare("SELECT 1 FROM hidden_videos WHERE video_id=?")
            .get(id)
        )
          throw Object.assign(new Error("请先恢复已移除的视频，再开始分析"), {
            status: 409,
          });
        if (video.isImage)
          throw Object.assign(new Error("图集暂不支持分析，请选择普通视频"), {
            status: 400,
          });
        if (
          this.context.db
            .prepare(
              "SELECT 1 FROM jobs WHERE video_id=? AND mode=? AND status IN ('queued','running')",
            )
            .get(id, mode)
        )
          throw Object.assign(
            new Error(
              mode === "hook"
                ? "所选视频已有排队或处理中的开头分析任务"
                : mode === "full"
                  ? "所选视频已有排队或处理中的全片分析任务"
                  : "所选视频已有排队或处理中的转写任务",
            ),
            { status: 409 },
          );
      }
      const batchId = randomUUID(),
        now = Date.now();
      const name =
        mode === "hook"
          ? `前${windowSeconds}秒分析 · ${ids.length} 条视频`
          : mode === "full"
            ? `全片结构分析 · ${ids.length} 条视频`
            : `全文转写 · ${ids.length} 条视频`;
      this.context.db
        .prepare(
          "INSERT INTO analysis_batches(id,name,created_at) VALUES(?,?,?)",
        )
        .run(batchId, name, now);
      const fingerprint = jobFingerprint(
        mode,
        windowSeconds,
        options.engine || "local",
      );
      const initialArtifacts =
        mode === "transcript" ? { asrEngine: options.engine || "binding" } : {};
      const jobIds = ids.map((videoId) => {
        const id = randomUUID();
        this.context.db
          .prepare(
            "INSERT INTO jobs(id,batch_id,video_id,status,stage,artifacts,created_at,updated_at,window_seconds,mode,input_fingerprint) VALUES(?,?,?,'queued','queued',?,?,?,?,?,?)",
          )
          .run(
            id,
            batchId,
            videoId,
            JSON.stringify(initialArtifacts),
            now,
            now,
            windowSeconds,
            mode,
            fingerprint,
          );
        return id;
      });
      this.context.addEvent("analysis.created", { batchId, jobIds, mode });
      return { batchId, jobIds, mode };
    });
  }

  jobFromRow(r: any, includeVideo = true): JobRecord {
    return {
      id: r.id,
      windowSeconds: r.window_seconds ?? 3,
      batchId: r.batch_id,
      videoId: r.video_id,
      status: r.status,
      stage: r.stage,
      progress: r.progress,
      artifacts: parse(r.artifacts),
      error: r.error,
      createdAt: r.created_at,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      updatedAt: r.updated_at,
      leaseUntil: r.lease_until,
      attempt: r.attempt,
      analysisId: r.analysis_id,
      mode: r.mode || "hook",
      parentJobId: r.parent_job_id,
      inputFingerprint: r.input_fingerprint || "",
      ...(includeVideo
        ? { video: this.dependencies.getVideo(r.video_id) }
        : {}),
    };
  }

  getJob(id: string): JobRecord | null {
    const row = this.context.db
      .prepare("SELECT * FROM jobs WHERE id=?")
      .get(id);
    return row ? this.jobFromRow(row) : null;
  }

  getBatch(id: string): any {
    const row = this.context.db
      .prepare("SELECT * FROM analysis_batches WHERE id=?")
      .get(id) as any;
    if (!row) return null;
    const jobs = this.context.db
      .prepare("SELECT * FROM jobs WHERE batch_id=? ORDER BY created_at,rowid")
      .all(id)
      .map((r) => this.jobFromRow(r));
    const completed = jobs.filter((j) => j.status === "completed").length,
      failed = jobs.filter((j) => j.status === "failed").length;
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      total: jobs.length,
      completed,
      failed,
      status: jobs.some((j) => j.status === "running")
        ? "running"
        : jobs.some((j) => j.status === "queued")
          ? "queued"
          : failed === jobs.length
            ? "failed"
            : "completed",
      jobs,
    };
  }

  batches() {
    return this.context.db
      .prepare(
        "SELECT id FROM analysis_batches ORDER BY created_at DESC,rowid DESC LIMIT 100",
      )
      .all()
      .map((r: any) => this.getBatch(r.id));
  }

  claimNextJob(leaseMs = 60000): JobRecord | null {
    return this.context.transaction(() => {
      const now = Date.now();
      this.context.db
        .prepare(
          "UPDATE jobs SET status='queued',stage='queued',error=NULL,lease_until=NULL,updated_at=? WHERE status='running' AND lease_until<?",
        )
        .run(now, now);
      const row = this.context.db
        .prepare(
          "SELECT * FROM jobs WHERE status='queued' ORDER BY created_at,rowid LIMIT 1",
        )
        .get() as any;
      if (!row) return null;
      this.context.db
        .prepare(
          "UPDATE jobs SET status='running',stage='starting',started_at=coalesce(started_at,?),updated_at=?,lease_until=?,attempt=attempt+1,error=NULL WHERE id=?",
        )
        .run(now, now, now + leaseMs, row.id);
      this.context.addEvent("job.started", {
        jobId: row.id,
        videoId: row.video_id,
        mode: row.mode,
      });
      return this.getJob(row.id);
    });
  }

  updateJob(
    id: string,
    update: {
      stage?: string;
      progress?: number;
      artifacts?: JsonObject;
      leaseUntil?: number;
    },
    expectedAttempt?: number,
  ) {
    return this.context.transaction(() => {
      const job = this.getJob(id);
      if (
        !job ||
        job.status !== "running" ||
        (expectedAttempt !== undefined && job.attempt !== expectedAttempt)
      )
        return false;
      const nextArtifacts = update.artifacts
        ? { ...job.artifacts, ...update.artifacts }
        : job.artifacts;
      const result = this.context.db
        .prepare(
          "UPDATE jobs SET stage=?,progress=?,artifacts=?,updated_at=?,lease_until=? WHERE id=? AND status='running' AND attempt=?",
        )
        .run(
          update.stage || job.stage,
          Math.max(0, Math.min(100, update.progress ?? job.progress)),
          JSON.stringify(nextArtifacts),
          Date.now(),
          update.leaseUntil ?? Date.now() + 60000,
          id,
          job.attempt,
        );
      if (!result.changes) return false;
      if (update.stage || update.artifacts)
        this.context.addEvent("job.updated", {
          jobId: id,
          stage: update.stage || job.stage,
        });
      return true;
    });
  }

  failJob(id: string, error: string, expectedAttempt?: number) {
    return this.context.transaction(() => {
      const job = this.getJob(id);
      if (
        !job ||
        job.status !== "running" ||
        (expectedAttempt !== undefined && job.attempt !== expectedAttempt)
      )
        return false;
      const result = this.context.db
        .prepare(
          "UPDATE jobs SET status='failed',error=?,finished_at=?,updated_at=?,lease_until=NULL WHERE id=? AND status='running' AND attempt=?",
        )
        .run(
          String(error).slice(0, 4000),
          Date.now(),
          Date.now(),
          id,
          job.attempt,
        );
      if (result.changes) this.context.addEvent("job.failed", { jobId: id });
      return !!result.changes;
    });
  }

  retryJob(id: string) {
    return this.context.transaction(() => {
      const job = this.getJob(id);
      if (!job) throw Object.assign(new Error("任务不存在"), { status: 404 });
      if (job.status !== "failed")
        throw Object.assign(
          new Error("只有失败任务可以重试；完成任务请重新分析以保留新版本"),
          { status: 409 },
        );
      if (
        this.context.db
          .prepare(
            "SELECT 1 FROM jobs WHERE video_id=? AND mode=? AND status IN ('queued','running')",
          )
          .get(job.videoId, job.mode)
      )
        throw Object.assign(new Error("此视频已有正在执行的同类任务"), {
          status: 409,
        });
      this.context.db
        .prepare(
          "UPDATE jobs SET status='queued',stage='queued',progress=0,error=NULL,finished_at=NULL,started_at=NULL,lease_until=NULL,updated_at=? WHERE id=?",
        )
        .run(Date.now(), id);
      this.context.addEvent("job.retried", { jobId: id });
      return this.getJob(id);
    });
  }

  completeJob(
    id: string,
    input: CompleteJobInput,
    expectedAttempt?: number,
  ): AnalysisRecord {
    return this.context.transaction(() => {
      const job = this.getJob(id);
      if (!job) throw new Error("任务不存在");
      if (expectedAttempt !== undefined && job.attempt !== expectedAttempt)
        throw new Error("任务租约已失效，旧执行进程不能保存结果");
      if (job.analysisId) return this.getAnalysis(job.analysisId)!;
      if (job.status !== "running")
        throw new Error("只能保存运行中任务的分析结果");
      const analysisId = randomUUID(),
        now = Date.now();
      const version = Number(
        (
          this.context.db
            .prepare(
              "SELECT coalesce(max(version),0)+1 AS version FROM analyses WHERE video_id=?",
            )
            .get(job.videoId) as any
        ).version,
      );
      const artifacts = { ...job.artifacts, ...(input.artifacts || {}) };
      this.context.db
        .prepare(
          "INSERT INTO analyses(id,video_id,job_id,version,model,prompt_version,report,artifacts,usage,created_at,duration_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          analysisId,
          job.videoId,
          id,
          version,
          input.model,
          input.promptVersion,
          JSON.stringify(input.report),
          JSON.stringify(artifacts),
          JSON.stringify(input.usage || {}),
          now,
          input.durationMs ?? now - (job.startedAt || now),
        );
      this.context.db
        .prepare(
          "UPDATE jobs SET status='completed',stage='completed',progress=100,artifacts=?,analysis_id=?,finished_at=?,updated_at=?,lease_until=NULL,error=NULL WHERE id=?",
        )
        .run(JSON.stringify(artifacts), analysisId, now, now, id);
      this.context.addEvent("job.completed", {
        jobId: id,
        analysisId,
        videoId: job.videoId,
        mode: job.mode,
      });
      return this.getAnalysis(analysisId)!;
    });
  }

  analysisFromRow(r: any): AnalysisRecord {
    return {
      id: r.id,
      videoId: r.video_id,
      jobId: r.job_id,
      version: r.version,
      model: r.model,
      promptVersion: r.prompt_version,
      report: parse(r.report),
      artifacts: parse(r.artifacts),
      usage: parse(r.usage),
      createdAt: r.created_at,
      durationMs: r.duration_ms,
    };
  }

  getAnalysis(id: string): AnalysisRecord | null {
    const row = this.context.db
      .prepare("SELECT * FROM analyses WHERE id=?")
      .get(id);
    return row ? this.analysisFromRow(row) : null;
  }

  analysesForVideo(id: string) {
    return this.context.db
      .prepare("SELECT * FROM analyses WHERE video_id=? ORDER BY version DESC")
      .all(id)
      .map((r) => this.analysisFromRow(r));
  }

  completeTranscriptJob(
    id: string,
    input: { transcriptId: string },
    expectedAttempt?: number,
  ): TranscriptVersion {
    return this.context.transaction(() => {
      const job = this.getJob(id);
      if (!job) throw new Error("任务不存在");
      if (expectedAttempt !== undefined && job.attempt !== expectedAttempt)
        throw new Error("任务租约已失效，旧执行进程不能保存结果");
      if (job.status !== "running")
        throw new Error("只能保存运行中任务的转写结果");
      const transcript = this.dependencies.getTranscript(input.transcriptId);
      if (!transcript) throw new Error("转写版本不存在");
      const now = Date.now();
      const artifacts = {
        ...job.artifacts,
        transcriptVersionId: transcript.id,
        transcriptVersion: transcript.version,
      };
      this.context.db
        .prepare(
          "UPDATE jobs SET status='completed',stage='completed',progress=100,artifacts=?,finished_at=?,updated_at=?,lease_until=NULL,error=NULL WHERE id=?",
        )
        .run(JSON.stringify(artifacts), now, now, id);
      this.context.addEvent("job.completed", {
        jobId: id,
        transcriptId: transcript.id,
        videoId: job.videoId,
        mode: job.mode,
      });
      return transcript;
    });
  }

  completeFullJob(
    id: string,
    input: CompleteJobInput & { transcriptVersionId: string | null },
    expectedAttempt?: number,
  ): FullAnalysisRecord {
    return this.context.transaction(() => {
      const job = this.getJob(id);
      if (!job) throw new Error("任务不存在");
      if (expectedAttempt !== undefined && job.attempt !== expectedAttempt)
        throw new Error("任务租约已失效，旧执行进程不能保存结果");
      if (job.status !== "running")
        throw new Error("只能保存运行中任务的分析结果");
      const analysisId = randomUUID(),
        now = Date.now();
      const version = Number(
        (
          this.context.db
            .prepare(
              "SELECT coalesce(max(version),0)+1 AS version FROM full_video_analyses WHERE video_id=?",
            )
            .get(job.videoId) as any
        ).version,
      );
      const artifacts = {
        ...job.artifacts,
        ...(input.artifacts || {}),
        transcriptVersionId: input.transcriptVersionId,
      };
      this.context.db
        .prepare(
          "INSERT INTO full_video_analyses(id,video_id,job_id,version,model,prompt_version,report,artifacts,usage,transcript_version_id,created_at,duration_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          analysisId,
          job.videoId,
          id,
          version,
          input.model,
          input.promptVersion,
          JSON.stringify(input.report),
          JSON.stringify(artifacts),
          JSON.stringify(input.usage || {}),
          input.transcriptVersionId,
          now,
          input.durationMs ?? now - (job.startedAt || now),
        );
      this.context.db
        .prepare(
          "UPDATE jobs SET status='completed',stage='completed',progress=100,artifacts=?,analysis_id=?,finished_at=?,updated_at=?,lease_until=NULL,error=NULL WHERE id=?",
        )
        .run(JSON.stringify(artifacts), analysisId, now, now, id);
      this.context.addEvent("job.completed", {
        jobId: id,
        analysisId,
        videoId: job.videoId,
        mode: job.mode,
      });
      return this.dependencies.getFullAnalysis(analysisId)!;
    });
  }

  deleteBatch(batchId: string) {
    if (!batchId || typeof batchId !== "string") {
      throw Object.assign(new Error("无效的批次ID"), { status: 400 });
    }
    return this.context.transaction(() => {
      const active = this.context.db
        .prepare(
          "SELECT 1 FROM jobs WHERE batch_id=? AND status IN ('queued','running') LIMIT 1",
        )
        .get(batchId);
      if (active)
        throw Object.assign(
          new Error("当前批次仍有正在处理或排队中的任务，无法删除。"),
          { status: 409 },
        );
      this.context.db.prepare("DELETE FROM jobs WHERE batch_id=?").run(batchId);
      this.context.db
        .prepare("DELETE FROM analysis_batches WHERE id=?")
        .run(batchId);
      this.context.addEvent("batch.deleted", { batchId });
      return { ok: true };
    });
  }

  deleteJob(jobId: string) {
    if (!jobId || typeof jobId !== "string") {
      throw Object.assign(new Error("无效的任务ID"), { status: 400 });
    }
    return this.context.transaction(() => {
      const job = this.context.db
        .prepare("SELECT status, batch_id FROM jobs WHERE id=?")
        .get(jobId) as any;
      if (!job) throw Object.assign(new Error("任务不存在"), { status: 404 });
      if (["queued", "running"].includes(job.status))
        throw Object.assign(new Error("处理中或排队中的任务无法删除。"), {
          status: 409,
        });
      this.context.db.prepare("DELETE FROM jobs WHERE id=?").run(jobId);
      this.context.addEvent("job.deleted", { jobId });
      return { ok: true };
    });
  }
}
