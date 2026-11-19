import { randomUUID } from "node:crypto";
import type { StoragePort } from "../../../contracts/storage.ts";
import type {
  AgentMessage,
  AgentRun,
  ComparisonReport,
  JsonObject,
} from "../../../contracts/types.ts";
import type { StoreContext } from "./context.ts";
import { parse } from "./encoding.ts";

export class ResearchRepository {
  deleteProject(id: string) {
    this.context.db.prepare("DELETE FROM research_projects WHERE id=?").run(id);
    this.context.addEvent("project.deleted", { id });
  }

  readonly context: StoreContext;
  readonly dependencies: Pick<StoragePort, "getVideo">;
  constructor(
    context: StoreContext,
    dependencies: Pick<StoragePort, "getVideo">,
  ) {
    this.context = context;
    this.dependencies = dependencies;
  }
  createProject(title: string, goal = "") {
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO research_projects(id,title,goal,status,created_at,updated_at) VALUES(?,?,?,?,?,?)",
      )
      .run(id, title.slice(0, 200), goal.slice(0, 4000), "active", now, now);
    this.context.addEvent("project.created", { id });
    return this.getProject(id)!;
  }

  projectFromRow(r: any) {
    return {
      id: r.id,
      title: r.title,
      goal: r.goal,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  getProject(id: string): any {
    const row = this.context.db
      .prepare("SELECT * FROM research_projects WHERE id=?")
      .get(id) as any;
    return row ? this.projectFromRow(row) : null;
  }

  listProjects() {
    return this.context.db
      .prepare("SELECT * FROM research_projects ORDER BY updated_at DESC")
      .all()
      .map((r: any) => ({
        ...this.projectFromRow(r),
        videoCount: Number(
          (
            this.context.db
              .prepare(
                "SELECT count(*) AS n FROM project_videos WHERE project_id=?",
              )
              .get(r.id) as any
          ).n,
        ),
      }));
  }

  updateProject(
    id: string,
    input: { title?: string; goal?: string; status?: string },
  ) {
    const project = this.getProject(id);
    if (!project)
      throw Object.assign(new Error("研究项目不存在"), { status: 404 });
    this.context.db
      .prepare(
        "UPDATE research_projects SET title=?,goal=?,status=?,updated_at=? WHERE id=?",
      )
      .run(
        input.title ?? project.title,
        input.goal ?? project.goal,
        input.status ?? project.status,
        Date.now(),
        id,
      );
    this.context.addEvent("project.updated", { id });
    return this.getProject(id)!;
  }

  addProjectMaterials(projectId: string, videoIds: string[]) {
    const project = this.getProject(projectId);
    if (!project)
      throw Object.assign(new Error("研究项目不存在"), { status: 404 });
    return this.context.transaction(() => {
      let added = 0;
      for (const videoId of [...new Set(videoIds)]) {
        const video = this.dependencies.getVideo(videoId);
        if (!video)
          throw Object.assign(new Error(`视频不存在：${videoId}`), {
            status: 404,
          });
        const result = this.context.db
          .prepare(
            "INSERT OR IGNORE INTO project_videos(project_id,video_id,added_at) VALUES(?,?,?)",
          )
          .run(projectId, videoId, Date.now());
        added += Number(result.changes);
      }
      this.context.db
        .prepare("UPDATE research_projects SET updated_at=? WHERE id=?")
        .run(Date.now(), projectId);
      this.context.addEvent("project.materials_updated", { projectId, added });
      return { ok: true, added };
    });
  }

  removeProjectMaterial(projectId: string, videoId: string) {
    this.context.db
      .prepare("DELETE FROM project_videos WHERE project_id=? AND video_id=?")
      .run(projectId, videoId);
    this.context.db
      .prepare("UPDATE research_projects SET updated_at=? WHERE id=?")
      .run(Date.now(), projectId);
    this.context.addEvent("project.materials_updated", {
      projectId,
      removed: videoId,
    });
  }

  projectMaterials(projectId: string) {
    const project = this.getProject(projectId);
    if (!project)
      throw Object.assign(new Error("研究项目不存在"), { status: 404 });
    const rows = this.context.db
      .prepare(
        "SELECT pv.video_id,pv.added_at FROM project_videos pv JOIN videos v ON v.id=pv.video_id WHERE pv.project_id=? ORDER BY pv.added_at",
      )
      .all(projectId) as any[];
    return rows.map((r) => ({
      videoId: r.video_id,
      addedAt: r.added_at,
      video: this.dependencies.getVideo(r.video_id),
    }));
  }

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
  ) {
    const project = this.getProject(projectId);
    if (!project)
      throw Object.assign(new Error("研究项目不存在"), { status: 404 });
    if (
      this.context.db
        .prepare(
          "SELECT 1 FROM agent_runs WHERE project_id=? AND status IN ('queued','running','waiting_for_input')",
        )
        .get(projectId)
    )
      throw Object.assign(
        new Error("该项目已有一个进行中的对话，请先继续或停止它"),
        { status: 409 },
      );
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO agent_runs(id,project_id,status,plan,system_version,user_template_version,prompt_snapshot,variables,error,rounds,attempt,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,NULL,0,0,?,?)",
      )
      .run(
        id,
        projectId,
        "queued",
        JSON.stringify({ steps: [] }),
        input.systemVersion,
        input.userTemplateVersion ?? null,
        JSON.stringify(input.promptSnapshot),
        JSON.stringify(input.variables),
        now,
        now,
      );
    this.context.addEvent("agent.run_created", { runId: id, projectId });
    return this.getRun(id)!;
  }

  runFromRow(r: any): AgentRun {
    return {
      id: r.id,
      projectId: r.project_id,
      status: r.status,
      plan: parse(r.plan),
      systemVersion: r.system_version,
      userTemplateVersion: r.user_template_version,
      promptSnapshot: parse(r.prompt_snapshot),
      variables: parse(r.variables),
      error: r.error,
      rounds: r.rounds,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      finishedAt: r.finished_at,
      leaseUntil: r.lease_until,
      attempt: r.attempt,
    } as AgentRun;
  }

  getRun(id: string): AgentRun | null {
    const row = this.context.db
      .prepare("SELECT * FROM agent_runs WHERE id=?")
      .get(id) as any;
    return row ? this.runFromRow(row) : null;
  }

  runForProject(projectId: string): AgentRun | null {
    const row = this.context.db
      .prepare(
        "SELECT * FROM agent_runs WHERE project_id=? ORDER BY created_at DESC LIMIT 1",
      )
      .get(projectId) as any;
    return row ? this.runFromRow(row) : null;
  }

  updateRun(
    id: string,
    update: {
      status?: string;
      plan?: JsonObject;
      error?: string | null;
      leaseUntil?: number | null;
      rounds?: number;
    },
  ) {
    return this.context.transaction(() => {
      const run = this.getRun(id);
      if (!run) return false;
      const finishedAt =
        update.status &&
        ["completed", "partial", "failed", "cancelled"].includes(update.status)
          ? Date.now()
          : run.finishedAt;
      this.context.db
        .prepare(
          "UPDATE agent_runs SET status=?,plan=?,error=?,lease_until=?,rounds=?,finished_at=?,updated_at=? WHERE id=?",
        )
        .run(
          update.status || run.status,
          update.plan ? JSON.stringify(update.plan) : JSON.stringify(run.plan),
          update.error === undefined ? run.error : update.error,
          update.leaseUntil === undefined ? run.leaseUntil : update.leaseUntil,
          update.rounds ?? run.rounds,
          finishedAt,
          Date.now(),
          id,
        );
      this.context.addEvent("agent.run_updated", {
        runId: id,
        status: update.status || run.status,
      });
      return true;
    });
  }

  claimNextRun(leaseMs = 60000): AgentRun | null {
    return this.context.transaction(() => {
      const now = Date.now();
      this.context.db
        .prepare(
          "UPDATE agent_runs SET status='queued',lease_until=NULL,updated_at=? WHERE status='running' AND lease_until<?",
        )
        .run(now, now);
      const row = this.context.db
        .prepare(
          "SELECT * FROM agent_runs WHERE status='queued' ORDER BY created_at LIMIT 1",
        )
        .get() as any;
      if (!row) return null;
      this.context.db
        .prepare(
          "UPDATE agent_runs SET status=?,lease_until=?,attempt=attempt+1,updated_at=? WHERE id=?",
        )
        .run("running", now + leaseMs, now, row.id);
      this.context.addEvent("agent.run_started", { runId: row.id });
      return this.getRun(row.id);
    });
  }

  addRunMessage(
    runId: string,
    message: {
      role: "user" | "assistant" | "system";
      kind: "chat" | "plan" | "proposal" | "notice";
      content: JsonObject;
    },
  ) {
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO agent_messages(id,run_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(
        id,
        runId,
        message.role,
        message.kind,
        JSON.stringify(message.content),
        now,
      );
    this.context.addEvent("agent.message_created", {
      runId,
      messageId: id,
      role: message.role,
    });
    return { id, runId, ...message, createdAt: now } as AgentMessage;
  }

  runMessages(runId: string): AgentMessage[] {
    return this.context.db
      .prepare(
        "SELECT * FROM agent_messages WHERE run_id=? ORDER BY created_at,rowid",
      )
      .all(runId)
      .map((r: any) => ({
        id: r.id,
        runId: r.run_id,
        role: r.role,
        kind: r.kind,
        content: parse(r.content),
        createdAt: r.created_at,
      }));
  }

  addToolCall(
    runId: string,
    call: {
      messageId?: string | null;
      tool: string;
      inputSummary: JsonObject;
      status?: string;
    },
  ) {
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO tool_calls(id,run_id,message_id,tool,input_summary,output_summary,status,product_refs,error,started_at) VALUES(?,?,?,?,?,?,?,?,NULL,?)",
      )
      .run(
        id,
        runId,
        call.messageId || null,
        call.tool,
        JSON.stringify(call.inputSummary),
        "{}",
        call.status || "running",
        "{}",
        now,
      );
    this.context.addEvent("agent.tool_started", {
      runId,
      toolCallId: id,
      tool: call.tool,
    });
    return id;
  }

  updateToolCall(
    id: string,
    update: {
      status: string;
      outputSummary?: JsonObject;
      productRefs?: JsonObject;
      error?: string | null;
    },
  ) {
    this.context.db
      .prepare(
        "UPDATE tool_calls SET status=?,output_summary=?,product_refs=?,error=?,finished_at=? WHERE id=?",
      )
      .run(
        update.status,
        JSON.stringify(update.outputSummary || {}),
        JSON.stringify(update.productRefs || {}),
        update.error ?? null,
        Date.now(),
        id,
      );
    this.context.addEvent("agent.tool_finished", {
      toolCallId: id,
      status: update.status,
    });
  }

  toolCallsForRun(runId: string) {
    return this.context.db
      .prepare(
        "SELECT * FROM tool_calls WHERE run_id=? ORDER BY started_at,rowid",
      )
      .all(runId)
      .map((r: any) => ({
        id: r.id,
        runId: r.run_id,
        messageId: r.message_id,
        tool: r.tool,
        inputSummary: parse(r.input_summary),
        outputSummary: parse(r.output_summary),
        status: r.status,
        productRefs: parse(r.product_refs),
        error: r.error,
        startedAt: r.started_at,
        finishedAt: r.finished_at,
      }));
  }

  insertComparison(
    projectId: string,
    title: string,
    report: JsonObject,
    sample: JsonObject,
    durationMs = 0,
  ): ComparisonReport {
    const now = Date.now(),
      id = randomUUID();
    const version = Number(
      (
        this.context.db
          .prepare(
            "SELECT coalesce(max(version),0)+1 AS version FROM comparison_reports WHERE project_id=?",
          )
          .get(projectId) as any
      ).version,
    );
    this.context.db
      .prepare(
        "INSERT INTO comparison_reports(id,project_id,title,version,report,sample,created_at,duration_ms) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        projectId,
        title,
        version,
        JSON.stringify(report),
        JSON.stringify(sample),
        now,
        durationMs,
      );
    this.context.addEvent("project.comparison_created", {
      projectId,
      comparisonId: id,
      version,
    });
    return this.getComparison(id)!;
  }

  getComparison(id: string): ComparisonReport | null {
    const row = this.context.db
      .prepare("SELECT * FROM comparison_reports WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          projectId: row.project_id,
          title: row.title,
          version: row.version,
          report: parse(row.report),
          sample: parse(row.sample),
          createdAt: row.created_at,
          durationMs: row.duration_ms,
        }
      : null;
  }

  comparisonsForProject(projectId: string): ComparisonReport[] {
    return this.context.db
      .prepare(
        "SELECT * FROM comparison_reports WHERE project_id=? ORDER BY version DESC",
      )
      .all(projectId)
      .map((r: any) => this.getComparison(r.id)!);
  }
}
