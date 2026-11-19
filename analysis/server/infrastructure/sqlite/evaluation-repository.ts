import { randomUUID } from "node:crypto";
import type { StoragePort } from "../../../contracts/storage.ts";
import type {
  EvaluationReview,
  EvaluationSample,
  JsonObject,
} from "../../../contracts/types.ts";
import type { StoreContext } from "./context.ts";
import { parse } from "./encoding.ts";

export class EvaluationRepository {
  readonly context: StoreContext;
  readonly dependencies: Pick<
    StoragePort,
    "getVideo" | "getTranscript" | "getFullAnalysis" | "getAnalysis"
  >;
  constructor(
    context: StoreContext,
    dependencies: Pick<
      StoragePort,
      "getVideo" | "getTranscript" | "getFullAnalysis" | "getAnalysis"
    >,
  ) {
    this.context = context;
    this.dependencies = dependencies;
  }
  createEvaluationSample(
    videoId: string,
    kind: string,
    reference: JsonObject,
    options: {
      windowSeconds?: number | null;
      notes?: string;
      heldOut?: boolean;
    } = {},
  ) {
    if (!this.dependencies.getVideo(videoId))
      throw Object.assign(new Error("视频不存在"), { status: 404 });
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO evaluation_samples(id,video_id,kind,window_seconds,reference,notes,held_out,created_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        videoId,
        kind,
        options.windowSeconds ?? null,
        JSON.stringify(reference),
        options.notes || "",
        options.heldOut ? 1 : 0,
        now,
      );
    this.context.addEvent("evaluation.sample_created", { sampleId: id });
    return this.getEvaluationSample(id)!;
  }

  getEvaluationSample(id: string): EvaluationSample | null {
    const row = this.context.db
      .prepare("SELECT * FROM evaluation_samples WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          videoId: row.video_id,
          kind: row.kind,
          windowSeconds: row.window_seconds,
          reference: parse(row.reference),
          notes: row.notes,
          heldOut: !!row.held_out,
          createdAt: row.created_at,
        }
      : null;
  }

  evaluationSamples(): EvaluationSample[] {
    return this.context.db
      .prepare("SELECT * FROM evaluation_samples ORDER BY created_at DESC")
      .all()
      .map((r: any) => this.getEvaluationSample(r.id)!);
  }

  createEvaluationReview(
    sampleId: string,
    analysisId: string,
    verdict: "support" | "doubt" | "error",
    reason: string,
  ): EvaluationReview {
    const sample = this.getEvaluationSample(sampleId);
    if (!sample)
      throw Object.assign(new Error("评测样本不存在"), { status: 404 });
    const artifact =
      sample.kind === "transcript"
        ? this.dependencies.getTranscript(analysisId)
        : sample.kind === "full"
          ? this.dependencies.getFullAnalysis(analysisId)
          : this.dependencies.getAnalysis(analysisId);
    if (!artifact || artifact.videoId !== sample.videoId)
      throw Object.assign(new Error("评测结果类型或视频不匹配"), {
        status: 400,
      });
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO evaluation_reviews(id,sample_id,analysis_id,verdict,reason,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(id, sampleId, analysisId, verdict, reason.slice(0, 2000), now);
    this.context.addEvent("evaluation.review_created", {
      reviewId: id,
      sampleId,
    });
    return this.getEvaluationReview(id)!;
  }

  getEvaluationReview(id: string): EvaluationReview | null {
    const row = this.context.db
      .prepare("SELECT * FROM evaluation_reviews WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          sampleId: row.sample_id,
          analysisId: row.analysis_id,
          verdict: row.verdict,
          reason: row.reason,
          createdAt: row.created_at,
        }
      : null;
  }

  evaluationReviews(sampleId: string): EvaluationReview[] {
    return this.context.db
      .prepare(
        "SELECT * FROM evaluation_reviews WHERE sample_id=? ORDER BY created_at DESC",
      )
      .all(sampleId)
      .map((r: any) => this.getEvaluationReview(r.id)!);
  }

  evaluationStats() {
    const total = Number(
      (
        this.context.db
          .prepare("SELECT count(*) AS n FROM evaluation_samples")
          .get() as any
      ).n,
    );
    const heldOut = Number(
      (
        this.context.db
          .prepare(
            "SELECT count(*) AS n FROM evaluation_samples WHERE held_out=1",
          )
          .get() as any
      ).n,
    );
    const reviewed = Number(
      (
        this.context.db
          .prepare(
            "SELECT count(DISTINCT sample_id) AS n FROM evaluation_reviews",
          )
          .get() as any
      ).n,
    );
    const verdicts = { support: 0, doubt: 0, error: 0 } as Record<
      string,
      number
    >;
    for (const row of this.context.db
      .prepare(
        "SELECT verdict,count(*) AS n FROM evaluation_reviews GROUP BY verdict",
      )
      .all() as any[])
      verdicts[row.verdict] = row.n;
    return { total, heldOut, reviewed, verdicts };
  }
}
