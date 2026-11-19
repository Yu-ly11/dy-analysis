import { randomUUID } from "node:crypto";
import type {
  FullAnalysisRecord,
  JsonObject,
  TranscriptVersion,
} from "../../../contracts/types.ts";
import type { StoreContext } from "./context.ts";
import { parse } from "./encoding.ts";

export class ArtifactsRepository {
  readonly context: StoreContext;
  readonly dependencies: Record<string, never>;
  constructor(context: StoreContext, dependencies: Record<string, never>) {
    this.context = context;
    this.dependencies = dependencies;
  }
  transcriptFromRow(r: any): TranscriptVersion {
    return {
      id: r.id,
      videoId: r.video_id,
      mediaVersion: r.media_version,
      version: r.version,
      source: r.source,
      parentVersionId: r.parent_version_id,
      text: r.text,
      segments: parse(r.segments, []),
      timing: r.timing,
      timingSource: r.timing_source,
      language: r.language,
      providerConfigSnapshot: parse(r.provider_config_snapshot),
      createdAt: r.created_at,
      editedAt: r.edited_at,
    };
  }

  getTranscript(id: string): TranscriptVersion | null {
    const row = this.context.db
      .prepare("SELECT * FROM transcript_versions WHERE id=?")
      .get(id) as any;
    return row ? this.transcriptFromRow(row) : null;
  }

  transcriptsForVideo(videoId: string): TranscriptVersion[] {
    return this.context.db
      .prepare(
        "SELECT * FROM transcript_versions WHERE video_id=? ORDER BY version DESC",
      )
      .all(videoId)
      .map((r: any) => this.transcriptFromRow(r));
  }

  latestTranscript(videoId: string): TranscriptVersion | null {
    const row = this.context.db
      .prepare(
        "SELECT * FROM transcript_versions WHERE video_id=? ORDER BY version DESC LIMIT 1",
      )
      .get(videoId) as any;
    return row ? this.transcriptFromRow(row) : null;
  }

  latestTranscripts() {
    return this.context.db
      .prepare(
        "SELECT tv.* FROM transcript_versions tv JOIN (SELECT video_id,max(version) AS version FROM transcript_versions GROUP BY video_id) latest ON latest.video_id=tv.video_id AND latest.version=tv.version ORDER BY tv.edited_at DESC LIMIT 500",
      )
      .all()
      .map((r: any) => this.transcriptFromRow(r));
  }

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
  ) {
    const now = Date.now();
    const version = Number(
      (
        this.context.db
          .prepare(
            "SELECT coalesce(max(version),0)+1 AS version FROM transcript_versions WHERE video_id=?",
          )
          .get(videoId) as any
      ).version,
    );
    const id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO transcript_versions(id,video_id,media_version,version,source,parent_version_id,text,segments,timing,timing_source,language,provider_config_snapshot,created_at,edited_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        videoId,
        input.mediaVersion,
        version,
        input.source,
        input.parentVersionId || null,
        input.text,
        JSON.stringify(input.segments || []),
        input.timing,
        input.timingSource || null,
        input.language || null,
        JSON.stringify(input.providerConfigSnapshot || {}),
        now,
        now,
      );
    this.context.addEvent("transcript.version_created", {
      videoId,
      version,
      source: input.source,
    });
    return this.getTranscript(id)!;
  }

  fullFromRow(r: any): FullAnalysisRecord {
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
      transcriptVersionId: r.transcript_version_id,
      createdAt: r.created_at,
      durationMs: r.duration_ms,
    };
  }

  getFullAnalysis(id: string): FullAnalysisRecord | null {
    const row = this.context.db
      .prepare("SELECT * FROM full_video_analyses WHERE id=?")
      .get(id) as any;
    return row ? this.fullFromRow(row) : null;
  }

  fullAnalysesForVideo(id: string) {
    return this.context.db
      .prepare(
        "SELECT * FROM full_video_analyses WHERE video_id=? ORDER BY version DESC",
      )
      .all(id)
      .map((r) => this.fullFromRow(r));
  }
}
