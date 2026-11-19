import { randomUUID } from "node:crypto";
import type {
  CreativeBrief,
  JsonObject,
  Outline,
  ScriptVersionRecord,
} from "../../../contracts/types.ts";
import type { StoreContext } from "./context.ts";
import { parse } from "./encoding.ts";

export class CreationRepository {
  readonly context: StoreContext;
  readonly dependencies: Record<string, never>;
  constructor(context: StoreContext, dependencies: Record<string, never>) {
    this.context = context;
    this.dependencies = dependencies;
  }
  insertBrief(
    projectId: string,
    content: JsonObject,
    status: "proposed" | "confirmed" = "proposed",
  ): CreativeBrief {
    const now = Date.now(),
      id = randomUUID();
    const version = Number(
      (
        this.context.db
          .prepare(
            "SELECT coalesce(max(version),0)+1 AS version FROM creative_briefs WHERE project_id=?",
          )
          .get(projectId) as any
      ).version,
    );
    this.context.db
      .prepare(
        "INSERT INTO creative_briefs(id,project_id,version,content,status,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(id, projectId, version, JSON.stringify(content), status, now);
    this.context.addEvent("project.brief_created", {
      projectId,
      briefId: id,
      version,
    });
    return this.getBrief(id)!;
  }

  getBrief(id: string): CreativeBrief | null {
    const row = this.context.db
      .prepare("SELECT * FROM creative_briefs WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          projectId: row.project_id,
          version: row.version,
          content: parse(row.content),
          status: row.status,
          createdAt: row.created_at,
        }
      : null;
  }

  briefsForProject(projectId: string): CreativeBrief[] {
    return this.context.db
      .prepare(
        "SELECT * FROM creative_briefs WHERE project_id=? ORDER BY version DESC",
      )
      .all(projectId)
      .map((r: any) => this.getBrief(r.id)!);
  }

  updateBriefStatus(id: string, status: string) {
    this.context.db
      .prepare("UPDATE creative_briefs SET status=? WHERE id=?")
      .run(status, id);
    if (status === "confirmed")
      this.context.db
        .prepare(
          "UPDATE creative_briefs SET status='superseded' WHERE project_id=(SELECT project_id FROM creative_briefs WHERE id=?) AND id<>?",
        )
        .run(id, id);
    this.context.addEvent("project.brief_updated", { briefId: id, status });
  }

  insertOutline(
    projectId: string,
    briefId: string | null,
    content: JsonObject,
    status: "proposed" | "confirmed" = "proposed",
  ): Outline {
    const now = Date.now(),
      id = randomUUID();
    const version = Number(
      (
        this.context.db
          .prepare(
            "SELECT coalesce(max(version),0)+1 AS version FROM outlines WHERE project_id=?",
          )
          .get(projectId) as any
      ).version,
    );
    this.context.db
      .prepare(
        "INSERT INTO outlines(id,project_id,brief_id,version,content,status,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        id,
        projectId,
        briefId,
        version,
        JSON.stringify(content),
        status,
        now,
      );
    this.context.addEvent("project.outline_created", {
      projectId,
      outlineId: id,
      version,
    });
    return this.getOutline(id)!;
  }

  getOutline(id: string): Outline | null {
    const row = this.context.db
      .prepare("SELECT * FROM outlines WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          projectId: row.project_id,
          briefId: row.brief_id,
          version: row.version,
          content: parse(row.content),
          status: row.status,
          createdAt: row.created_at,
        }
      : null;
  }

  outlinesForProject(projectId: string): Outline[] {
    return this.context.db
      .prepare(
        "SELECT * FROM outlines WHERE project_id=? ORDER BY version DESC",
      )
      .all(projectId)
      .map((r: any) => this.getOutline(r.id)!);
  }

  updateOutlineStatus(id: string, status: string) {
    this.context.db
      .prepare("UPDATE outlines SET status=? WHERE id=?")
      .run(status, id);
    if (status === "confirmed")
      this.context.db
        .prepare(
          "UPDATE outlines SET status='superseded' WHERE project_id=(SELECT project_id FROM outlines WHERE id=?) AND id<>?",
        )
        .run(id, id);
    this.context.addEvent("project.outline_updated", { outlineId: id, status });
  }

  insertScriptVersion(
    projectId: string,
    content: JsonObject,
    source: "agent" | "user" | "patch",
    briefId: string | null = null,
    outlineId: string | null = null,
  ): ScriptVersionRecord {
    const now = Date.now(),
      id = randomUUID();
    const version = Number(
      (
        this.context.db
          .prepare(
            "SELECT coalesce(max(version),0)+1 AS version FROM script_versions WHERE project_id=?",
          )
          .get(projectId) as any
      ).version,
    );
    this.context.db
      .prepare(
        "INSERT INTO script_versions(id,project_id,brief_id,outline_id,version,source,content,created_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        projectId,
        briefId,
        outlineId,
        version,
        source,
        JSON.stringify(content),
        now,
      );
    this.context.addEvent("project.script_version_created", {
      projectId,
      scriptId: id,
      version,
      source,
    });
    return this.getScriptVersion(id)!;
  }

  getScriptVersion(id: string): ScriptVersionRecord | null {
    const row = this.context.db
      .prepare("SELECT * FROM script_versions WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          projectId: row.project_id,
          briefId: row.brief_id,
          outlineId: row.outline_id,
          version: row.version,
          source: row.source,
          content: parse(row.content),
          createdAt: row.created_at,
        }
      : null;
  }

  scriptVersionsForProject(projectId: string): ScriptVersionRecord[] {
    return this.context.db
      .prepare(
        "SELECT * FROM script_versions WHERE project_id=? ORDER BY version DESC",
      )
      .all(projectId)
      .map((r: any) => this.getScriptVersion(r.id)!);
  }
}
