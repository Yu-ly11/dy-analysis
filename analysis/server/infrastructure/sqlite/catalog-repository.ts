import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import type {
  JsonObject,
  SyncChange,
  VideoRecord,
} from "../../../contracts/types.ts";
import type { StoreContext } from "./context.ts";
import {
  asObject,
  mergeKnown,
  numberOrNull,
  parse,
  safeRemoteUrl,
  string,
  timestamp,
} from "./encoding.ts";

export class CatalogRepository {
  readonly context: StoreContext;
  readonly dependencies: Record<string, never>;
  constructor(context: StoreContext, dependencies: Record<string, never>) {
    this.context = context;
    this.dependencies = dependencies;
  }
  touchSource(sourceId: string, info: JsonObject = {}) {
    this.context.db
      .prepare(
        `INSERT INTO sources(id,name,last_seen,pending_count,extension_version) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE sources.name END,pending_count=excluded.pending_count,extension_version=CASE WHEN excluded.extension_version<>'' THEN excluded.extension_version ELSE sources.extension_version END`,
      )
      .run(
        sourceId,
        string(info.name).slice(0, 120),
        Date.now(),
        Math.max(0, Math.min(1000000, Number(info.pendingCount) || 0)),
        string(info.extensionVersion || info.version).slice(0, 60),
      );
  }

  sources() {
    return this.context.db
      .prepare("SELECT * FROM sources ORDER BY last_seen DESC")
      .all()
      .map((r: any) => ({
        id: r.id,
        name: r.name,
        lastSeen: r.last_seen,
        lastSyncAt: r.last_sync,
        pendingCount: r.pending_count,
        extensionVersion: r.extension_version,
        online: Date.now() - r.last_seen < 90000,
      }));
  }

  sync(sourceId: string, changes: SyncChange[]) {
    let updated = 0,
      ignored = 0;
    const accepted: Array<{ kind: string; id: string; revision: number }> = [];
    this.context.transaction(() => {
      for (const change of changes) {
        const previous = this.context.db
          .prepare(
            "SELECT revision FROM sync_revisions WHERE source_id=? AND kind=? AND entity_id=?",
          )
          .get(sourceId, change.kind, change.id) as any;
        accepted.push({
          kind: change.kind,
          id: change.id,
          revision: change.revision,
        });
        if (previous && previous.revision >= change.revision) {
          ignored++;
          continue;
        }
        this.upsertEntity(change.kind, change.id, change.data);
        this.context.db
          .prepare(
            "INSERT INTO sync_revisions(source_id,kind,entity_id,revision) VALUES(?,?,?,?) ON CONFLICT(source_id,kind,entity_id) DO UPDATE SET revision=excluded.revision",
          )
          .run(sourceId, change.kind, change.id, change.revision);
        updated++;
      }
      this.touchSource(sourceId);
      this.context.db
        .prepare("UPDATE sources SET last_sync=? WHERE id=?")
        .run(Date.now(), sourceId);
      if (updated) this.context.addEvent("sync.updated", { sourceId, updated });
    });
    return { accepted, updated, ignored };
  }

  upsertEntity(kind: string, id: string, input: JsonObject) {
    const now = Date.now();
    if (kind === "video") {
      const existing = this.context.db
        .prepare("SELECT raw,updated_at FROM videos WHERE id=?")
        .get(id) as any;
      const incomingAt = timestamp(input._updatedAt || input.updatedAt, now);
      // Device revision controls each source; capture time prevents an older source overwriting a newer snapshot.
      if (existing && incomingAt < existing.updated_at) return;
      const raw = mergeKnown(existing ? parse(existing.raw) : {}, input);
      delete raw._localMediaPath;
      delete raw.localMediaPath;
      raw.aweme_id = id;
      const author = asObject(raw.author),
        stats = asObject(raw.statistics);
      this.context.db
        .prepare(
          `INSERT INTO videos(id,raw,title,author_name,author_id,cover_url,video_url,play_uri,likes,comments,shares,saves,duration_ms,is_image,collected_at,updated_at,batch_id,keyword) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,title=excluded.title,author_name=excluded.author_name,author_id=excluded.author_id,cover_url=excluded.cover_url,video_url=excluded.video_url,play_uri=excluded.play_uri,likes=excluded.likes,comments=excluded.comments,shares=excluded.shares,saves=excluded.saves,duration_ms=excluded.duration_ms,is_image=excluded.is_image,updated_at=excluded.updated_at,batch_id=CASE WHEN excluded.batch_id<>'' THEN excluded.batch_id ELSE videos.batch_id END,keyword=excluded.keyword`,
        )
        .run(
          id,
          JSON.stringify(raw),
          string(raw.desc || raw.title, "未命名视频").slice(0, 20000),
          string(author.nickname || raw.authorName).slice(0, 1000),
          string(author.sec_uid || author.uid || raw.authorId),
          safeRemoteUrl(raw.cover_best || raw.cover_url || raw.coverUrl),
          safeRemoteUrl(raw.video_url || raw.videoUrl),
          string(raw.play_uri || raw.playUri),
          numberOrNull(stats.digg_count ?? raw.likes),
          numberOrNull(stats.comment_count ?? raw.comments),
          numberOrNull(stats.share_count ?? raw.shareCount ?? raw.shares),
          numberOrNull(stats.collect_count ?? raw.saves),
          Math.max(0, Number(raw.duration || raw.durationMs) || 0),
          raw.is_image ||
            raw.isImage ||
            (raw.image_urls?.length && !raw.play_uri && !raw.video_url)
            ? 1
            : 0,
          timestamp(raw._collectedAt || raw.collectedAt, now),
          incomingAt,
          string(raw._batchId || raw.batchId),
          string(raw._keyword || raw.keyword),
        );
      const batchId = string(input._batchId || input.batchId);
      if (batchId && !["manual", "legacy"].includes(batchId))
        this.context.db
          .prepare(
            "INSERT OR IGNORE INTO batch_videos(batch_id,video_id) VALUES(?,?)",
          )
          .run(batchId, id);
      if (author.sec_uid || author.uid)
        this.upsertEntity("author", string(author.sec_uid || author.uid), {
          ...author,
          _updatedAt: incomingAt,
        });
    } else if (kind === "author") {
      const existing = this.context.db
        .prepare("SELECT raw,updated_at FROM authors WHERE id=?")
        .get(id) as any;
      const at = timestamp(input._updatedAt, now);
      if (existing && at < existing.updated_at) return;
      const raw = mergeKnown(existing ? parse(existing.raw) : {}, input);
      this.context.db
        .prepare(
          "INSERT INTO authors(id,raw,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,updated_at=excluded.updated_at",
        )
        .run(id, JSON.stringify(raw), at);
      if (raw.nickname)
        this.context.db
          .prepare("UPDATE videos SET author_name=? WHERE author_id=?")
          .run(string(raw.nickname), id);
    } else if (kind === "comment") {
      this.context.db
        .prepare(
          "INSERT INTO comments(id,video_id,raw,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,updated_at=excluded.updated_at",
        )
        .run(
          id,
          string(input.aweme_id),
          JSON.stringify(input),
          timestamp(input._updatedAt, now),
        );
    } else if (kind === "batch") {
      this.context.db
        .prepare(
          "INSERT INTO collection_batches(id,raw,name,keyword,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,name=excluded.name,keyword=excluded.keyword",
        )
        .run(
          id,
          JSON.stringify(input),
          string(input.label || input.name, "未命名采集"),
          string(input.keyword),
          timestamp(input.startedAt || input.createdAt, now),
        );
      // Optional explicit membership is recorded, never inferred from overwritten historical keywords.
      if (Array.isArray(input.videoIds))
        for (const vid of input.videoIds.slice(0, 10000))
          if (
            this.context.db
              .prepare("SELECT 1 FROM videos WHERE id=?")
              .get(String(vid))
          )
            this.context.db
              .prepare(
                "INSERT OR IGNORE INTO batch_videos(batch_id,video_id) VALUES(?,?)",
              )
              .run(id, String(vid));
    }
  }

  setLocalMedia(videoId: string, relativePath: string) {
    this.context.db
      .prepare("UPDATE videos SET media_path=? WHERE id=?")
      .run(relativePath, videoId);
  }

  hideVideos(ids: string[], restore = false) {
    return this.context.transaction(() => {
      for (const id of ids) {
        if (!this.getVideo(id))
          throw Object.assign(new Error("视频不存在"), { status: 404 });
        if (
          !restore &&
          this.context.db
            .prepare(
              "SELECT 1 FROM jobs WHERE video_id=? AND status IN ('queued','running')",
            )
            .get(id)
        )
          throw Object.assign(new Error("请等待当前任务结束后再移除视频"), {
            status: 409,
          });
        if (restore)
          this.context.db
            .prepare("DELETE FROM hidden_videos WHERE video_id=?")
            .run(id);
        else
          this.context.db
            .prepare(
              "INSERT OR IGNORE INTO hidden_videos(video_id,hidden_at) VALUES(?,?)",
            )
            .run(id, Date.now());
      }
      this.context.addEvent(restore ? "videos.restored" : "videos.hidden", {
        videoIds: ids,
      });
      return { ok: true, count: ids.length };
    });
  }

  deleteVideos(ids: string[]) {
    return this.context.transaction(() => {
      const uniqueIds = [...new Set(ids)];
      if (!uniqueIds.length) return { ok: true, count: 0 };
      for (const id of uniqueIds) {
        if (
          this.context.db
            .prepare(
              "SELECT 1 FROM jobs WHERE video_id=? AND status IN ('queued','running')",
            )
            .get(id)
        ) {
          throw Object.assign(
            new Error(
              "视频有正在处理中的任务，请等待任务完成或失败后再彻底删除",
            ),
            { status: 409 },
          );
        }
      }
      for (const id of uniqueIds) {
        const sampleRows = this.context.db
          .prepare("SELECT id FROM evaluation_samples WHERE video_id=?")
          .all(id) as any[];
        for (const sample of sampleRows) {
          this.context.db
            .prepare("DELETE FROM evaluation_reviews WHERE sample_id=?")
            .run(sample.id);
        }
        this.context.db
          .prepare("DELETE FROM evaluation_samples WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM project_videos WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM analyses WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM full_video_analyses WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM transcript_versions WHERE video_id=?")
          .run(id);
        this.context.db.prepare("DELETE FROM jobs WHERE video_id=?").run(id);
        this.context.db
          .prepare("DELETE FROM batch_videos WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM hidden_videos WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM media_requests WHERE video_id=?")
          .run(id);
        this.context.db
          .prepare("DELETE FROM comments WHERE video_id=?")
          .run(id);
        this.context.db.prepare("DELETE FROM videos WHERE id=?").run(id);

        const mediaDir = path.join(this.context.dataDir, "media", id);
        try {
          if (existsSync(mediaDir)) {
            rmSync(mediaDir, { recursive: true, force: true });
          }
        } catch (e) {
          console.warn(`[deleteVideos] 清理媒体目录失败: ${mediaDir}`, e);
        }
      }
      this.context.addEvent("videos.deleted", { videoIds: uniqueIds });
      return { ok: true, count: uniqueIds.length };
    });
  }

  setVideoMediaMetadata(
    videoId: string,
    metadata: { durationMs?: number; coverUrl?: string },
  ) {
    const video = this.getVideo(videoId);
    if (!video) return;
    let coverUrl = video.coverUrl;
    if (
      metadata.coverUrl?.startsWith("/media/") &&
      !metadata.coverUrl.includes("..") &&
      !metadata.coverUrl.includes("\\")
    )
      coverUrl = metadata.coverUrl;
    const durationMs =
      Number.isFinite(metadata.durationMs) && metadata.durationMs! > 0
        ? metadata.durationMs!
        : video.durationMs;
    this.context.db
      .prepare("UPDATE videos SET duration_ms=?,cover_url=? WHERE id=?")
      .run(durationMs, coverUrl, videoId);
    this.context.addEvent("video.metadata_updated", { videoId });
  }

  videoFromRow(row: any): VideoRecord {
    const latest = this.context.db
      .prepare(
        "SELECT status FROM jobs WHERE video_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1",
      )
      .get(row.id) as any;
    const analysis = this.context.db
      .prepare(
        "SELECT id,artifacts FROM analyses WHERE video_id=? ORDER BY version DESC LIMIT 1",
      )
      .get(row.id) as any;
    const fullAnalysis = this.context.db
      .prepare(
        "SELECT id FROM full_video_analyses WHERE video_id=? ORDER BY version DESC LIMIT 1",
      )
      .get(row.id) as any;
    const localCover = analysis
      ? parse(analysis.artifacts).frames?.[0]?.url
      : "";
    const raw = parse(row.raw);
    const platformCover =
      safeRemoteUrl(raw.cover_best) ||
      safeRemoteUrl(raw.cover_url) ||
      safeRemoteUrl(raw.coverUrl);
    if (platformCover) row.cover_url = platformCover;
    else if (
      !row.cover_url &&
      typeof localCover === "string" &&
      localCover.startsWith("/media/")
    )
      row.cover_url = localCover;
    return {
      id: row.id,
      title: row.title,
      authorName: row.author_name,
      authorId: row.author_id,
      coverUrl: row.cover_url,
      videoUrl: row.video_url,
      playUri: row.play_uri,
      localMediaPath: row.media_path,
      likes: row.likes,
      comments: row.comments,
      shares: row.shares,
      saves: row.saves,
      durationMs: row.duration_ms,
      isImage: !!row.is_image,
      collectedAt: row.collected_at,
      updatedAt: row.updated_at,
      batchId: row.batch_id,
      keyword: row.keyword,
      status: latest?.status || (analysis || fullAnalysis ? "completed" : "unanalysed"),
      latestAnalysisId: analysis?.id || null,
      latestFullAnalysisId: fullAnalysis?.id || null,
      raw: parse(row.raw),
    };
  }

  getVideo(id: string): VideoRecord | null {
    const row = this.context.db
      .prepare("SELECT * FROM videos WHERE id=?")
      .get(id);
    return row ? this.videoFromRow(row) : null;
  }

  listVideos(
    query: {
      search?: string;
      status?: string;
      batchId?: string;
      sort?: string;
      page?: number;
      limit?: number;
    } = {},
  ) {
    const page = Math.max(1, Math.floor(query.page || 1)),
      limit = Math.max(1, Math.min(100, Math.floor(query.limit || 24)));
    const where: string[] = [
        query.status === "hidden"
          ? "EXISTS(SELECT 1 FROM hidden_videos hv WHERE hv.video_id=v.id)"
          : "NOT EXISTS(SELECT 1 FROM hidden_videos hv WHERE hv.video_id=v.id)",
      ],
      params: Array<string | number> = [];
    if (query.search) {
      where.push(
        "(v.title LIKE ? ESCAPE '\\' OR v.author_name LIKE ? ESCAPE '\\')",
      );
      const value = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      params.push(value, value);
    }
    if (query.batchId && query.batchId !== "all") {
      where.push(
        "(v.batch_id=? OR EXISTS(SELECT 1 FROM batch_videos bv WHERE bv.video_id=v.id AND bv.batch_id=?))",
      );
      params.push(query.batchId, query.batchId);
    }
    if (query.status && !["all", "hidden"].includes(query.status)) {
      where.push(
        `coalesce((SELECT j.status FROM jobs j WHERE j.video_id=v.id ORDER BY j.created_at DESC,j.rowid DESC LIMIT 1),'unanalysed')=?`,
      );
      params.push(query.status);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number(
      (
        this.context.db
          .prepare(`SELECT count(*) AS count FROM videos v ${clause}`)
          .get(...params) as any
      ).count,
    );
    const order =
      query.sort === "likes"
        ? "v.likes DESC,v.collected_at DESC"
        : query.sort === "oldest"
          ? "v.collected_at ASC,v.id ASC"
          : "v.collected_at DESC,v.id DESC";
    const rows = this.context.db
      .prepare(
        `SELECT v.* FROM videos v ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, (page - 1) * limit);
    return { items: rows.map((r) => this.videoFromRow(r)), total, page, limit };
  }

  collectionBatches() {
    return this.context.db
      .prepare(
        `SELECT b.*,(SELECT count(*) FROM batch_videos bv WHERE bv.batch_id=b.id) AS video_count FROM collection_batches b ORDER BY created_at DESC`,
      )
      .all()
      .map((r: any) => ({
        id: r.id,
        name: r.name,
        keyword: r.keyword,
        createdAt: r.created_at,
        videoCount: r.video_count,
      }));
  }

  dashboard() {
    const counts: Record<string, number> = {
      unanalysed: 0,
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
    };
    const rows = this.context.db
      .prepare(
        `SELECT coalesce((SELECT j.status FROM jobs j WHERE j.video_id=v.id ORDER BY j.created_at DESC,j.rowid DESC LIMIT 1),'unanalysed') AS status,count(*) AS count FROM videos v WHERE NOT EXISTS(SELECT 1 FROM hidden_videos hv WHERE hv.video_id=v.id) GROUP BY status`,
      )
      .all() as any[];
    for (const r of rows) counts[r.status] = r.count;
    return {
      videoCount: Object.values(counts).reduce((a, b) => a + b, 0),
      authorCount: (
        this.context.db
          .prepare("SELECT count(*) AS n FROM authors")
          .get() as any
      ).n,
      commentCount: (
        this.context.db
          .prepare("SELECT count(*) AS n FROM comments")
          .get() as any
      ).n,
      counts,
      collectionBatches: this.collectionBatches(),
      connection: { sources: this.sources() },
    };
  }

  requestMediaRefresh(videoId: string) {
    const now = Date.now();
    const pending = this.context.db
      .prepare(
        "SELECT * FROM media_requests WHERE video_id=? AND status='pending' AND created_at>? ORDER BY created_at DESC LIMIT 1",
      )
      .get(videoId, now - 60000) as any;
    if (pending)
      return {
        id: pending.id,
        videoId,
        status: pending.status,
        createdAt: pending.created_at,
      };
    const id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO media_requests(id,video_id,status,created_at) VALUES(?,?,'pending',?)",
      )
      .run(id, videoId, now);
    this.context.addEvent("media.refresh_requested", {
      requestId: id,
      videoId,
    });
    return { id, videoId, status: "pending", createdAt: now };
  }

  getMediaRefresh(id: string): any {
    const r = this.context.db
      .prepare("SELECT * FROM media_requests WHERE id=?")
      .get(id) as any;
    return r
      ? {
          id: r.id,
          videoId: r.video_id,
          status: r.status,
          record: parse(r.record, null),
          error: r.error,
          createdAt: r.created_at,
          finishedAt: r.finished_at,
        }
      : null;
  }

  pendingMediaRequests() {
    return this.context.db
      .prepare(
        "SELECT id,video_id,created_at FROM media_requests WHERE status='pending' AND created_at>? ORDER BY created_at LIMIT 10",
      )
      .all(Date.now() - 120000)
      .map((r: any) => ({
        id: r.id,
        videoId: r.video_id,
        createdAt: r.created_at,
      }));
  }

  finishMediaRefresh(
    id: string,
    result: { ok: boolean; record?: JsonObject; error?: string },
  ) {
    const request = this.getMediaRefresh(id);
    if (!request || request.status !== "pending") return false;
    if (result.ok && result.record)
      this.upsertEntity("video", request.videoId, {
        ...result.record,
        _updatedAt: Date.now(),
      });
    this.context.db
      .prepare(
        "UPDATE media_requests SET status=?,record=?,error=?,finished_at=? WHERE id=?",
      )
      .run(
        result.ok ? "completed" : "failed",
        result.record ? JSON.stringify(result.record) : null,
        result.error ? String(result.error).slice(0, 2000) : null,
        Date.now(),
        id,
      );
    this.context.addEvent("media.refreshed", {
      requestId: id,
      videoId: request.videoId,
      ok: result.ok,
    });
    return true;
  }
}
