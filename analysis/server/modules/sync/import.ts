import type { SyncChange } from "../../../contracts/types.ts";
import { fail, object, safeId } from "../shared/validation.ts";
export function parseImport(input: any): SyncChange[] {
  const records: SyncChange[] = [],
    now = Date.now();
  const push = (kind: SyncChange["kind"], value: any, fallbackId?: string) => {
    if (!object(value)) return;
    const id = String(
      kind === "video"
        ? value.aweme_id || value.id || fallbackId || ""
        : kind === "author"
          ? value.sec_uid || value.uid || value.id || fallbackId || ""
          : kind === "comment"
            ? value.cid || value.id || fallbackId || ""
            : value.id || fallbackId || "",
    );
    if (!safeId(id)) return;
    records.push({ kind, id, revision: now, data: value });
  };
  const ingest = (value: any, hint?: SyncChange["kind"]) => {
    if (Array.isArray(value)) {
      for (const entry of value) ingest(entry, hint);
      return;
    }
    if (!object(value)) return;
    if (value.aweme_detail) {
      push("video", value.aweme_detail);
      return;
    }
    if (value.cid) {
      push("comment", value);
      return;
    }
    if (value.aweme_id || (value.id && (value.desc || value.title))) {
      push(hint || "video", value);
      return;
    }
    if (hint && (value.id || value.sec_uid || value.uid)) {
      push(hint, value);
      return;
    }
    if (value.sec_uid && value.nickname) {
      push("author", value);
      return;
    }
    for (const [key, content] of Object.entries(value)) {
      const kind = (
        {
          videos: "video",
          dy_videos: "video",
          authors: "author",
          dy_authors: "author",
          comments: "comment",
          dy_comments: "comment",
          batches: "batch",
          dy_batches: "batch",
        } as Record<string, SyncChange["kind"]>
      )[key];
      if (kind) {
        if (Array.isArray(content)) content.forEach((v) => push(kind, v));
        else if (object(content))
          for (const [id, record] of Object.entries(content))
            push(kind, record, id);
      } else if (["items", "list", "data", "aweme_list"].includes(key))
        ingest(content, hint);
      else if (
        object(content) &&
        (content.aweme_id || content.cid || content.sec_uid)
      )
        ingest(content, hint);
    }
  };
  ingest(input);
  if (records.length > 5000) throw fail("每次最多导入 5000 条记录，请分批导出");
  if (!records.length)
    throw fail("没有识别到视频记录，请导入插件导出的 JSON 文件");
  // Videos before batch membership; an import may contain all entity kinds in arbitrary order.
  return records.sort(
    (a, b) => (a.kind === "batch" ? 1 : 0) - (b.kind === "batch" ? 1 : 0),
  );
}
