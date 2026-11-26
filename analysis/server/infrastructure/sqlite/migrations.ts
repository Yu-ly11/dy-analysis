import type { DatabaseSync } from "node:sqlite";
// Preserve the existing schema and idempotent upgrades; no data rewrite.
export function migrateSchema(db: DatabaseSync) {
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,name TEXT NOT NULL DEFAULT '',last_seen INTEGER NOT NULL,pending_count INTEGER NOT NULL DEFAULT 0,extension_version TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS sync_revisions(source_id TEXT NOT NULL,kind TEXT NOT NULL,entity_id TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(source_id,kind,entity_id));
      CREATE TABLE IF NOT EXISTS videos(id TEXT PRIMARY KEY,raw TEXT NOT NULL,title TEXT NOT NULL,author_name TEXT NOT NULL,author_id TEXT NOT NULL,cover_url TEXT NOT NULL,video_url TEXT NOT NULL,play_uri TEXT NOT NULL,media_path TEXT,likes INTEGER,comments INTEGER,shares INTEGER,saves INTEGER,duration_ms REAL NOT NULL DEFAULT 0,is_image INTEGER NOT NULL DEFAULT 0,collected_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,batch_id TEXT NOT NULL DEFAULT '',keyword TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS authors(id TEXT PRIMARY KEY,raw TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,video_id TEXT NOT NULL DEFAULT '',raw TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS collection_batches(id TEXT PRIMARY KEY,raw TEXT NOT NULL,name TEXT NOT NULL,keyword TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS batch_videos(batch_id TEXT NOT NULL,video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,PRIMARY KEY(batch_id,video_id));
      CREATE TABLE IF NOT EXISTS analysis_batches(id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES analysis_batches(id),video_id TEXT NOT NULL REFERENCES videos(id),status TEXT NOT NULL,stage TEXT NOT NULL,progress REAL NOT NULL DEFAULT 0,artifacts TEXT NOT NULL DEFAULT '{}',error TEXT,created_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER,updated_at INTEGER NOT NULL,lease_until INTEGER,attempt INTEGER NOT NULL DEFAULT 0,analysis_id TEXT);
      CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status,created_at);
      CREATE INDEX IF NOT EXISTS jobs_video ON jobs(video_id,created_at);
      CREATE TABLE IF NOT EXISTS analyses(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),job_id TEXT UNIQUE REFERENCES jobs(id) ON DELETE SET NULL,version INTEGER NOT NULL,model TEXT NOT NULL,prompt_version TEXT NOT NULL,report TEXT NOT NULL,artifacts TEXT NOT NULL,usage TEXT NOT NULL,created_at INTEGER NOT NULL,duration_ms REAL NOT NULL DEFAULT 0,UNIQUE(video_id,version));
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT NOT NULL,payload TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS media_requests(id TEXT PRIMARY KEY,video_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',record TEXT,error TEXT,created_at INTEGER NOT NULL,finished_at INTEGER);
      CREATE TABLE IF NOT EXISTS hidden_videos(video_id TEXT PRIMARY KEY REFERENCES videos(id),hidden_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS media_requests_status ON media_requests(status,created_at);
      CREATE TABLE IF NOT EXISTS service_connections(id TEXT PRIMARY KEY,name TEXT NOT NULL,base_url TEXT NOT NULL,protocol TEXT NOT NULL DEFAULT 'openai-compatible',timeout_ms INTEGER NOT NULL DEFAULT 90000,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS model_profiles(id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES service_connections(id) ON DELETE CASCADE,name TEXT NOT NULL,model TEXT NOT NULL,capabilities TEXT NOT NULL DEFAULT '[]',tested TEXT NOT NULL DEFAULT '[]',params TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS role_bindings(role TEXT PRIMARY KEY,kind TEXT NOT NULL DEFAULT 'api',profile_id TEXT,config TEXT NOT NULL DEFAULT '{}',updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS transcript_versions(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),media_version TEXT,version INTEGER NOT NULL,source TEXT NOT NULL,parent_version_id TEXT,text TEXT NOT NULL,segments TEXT NOT NULL DEFAULT '[]',timing TEXT NOT NULL DEFAULT 'none',timing_source TEXT,language TEXT,provider_config_snapshot TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL,edited_at INTEGER NOT NULL,UNIQUE(video_id,version));
      CREATE TABLE IF NOT EXISTS full_video_analyses(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),job_id TEXT UNIQUE REFERENCES jobs(id) ON DELETE SET NULL,version INTEGER NOT NULL,model TEXT NOT NULL,prompt_version TEXT NOT NULL,report TEXT NOT NULL,artifacts TEXT NOT NULL,usage TEXT NOT NULL,transcript_version_id TEXT,created_at INTEGER NOT NULL,duration_ms REAL NOT NULL DEFAULT 0,UNIQUE(video_id,version));
      CREATE TABLE IF NOT EXISTS research_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,goal TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS project_videos(project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,video_id TEXT NOT NULL REFERENCES videos(id),added_at INTEGER NOT NULL,PRIMARY KEY(project_id,video_id));
      CREATE TABLE IF NOT EXISTS agent_runs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,status TEXT NOT NULL,plan TEXT NOT NULL DEFAULT '{}',system_version TEXT NOT NULL,user_template_version INTEGER,prompt_snapshot TEXT NOT NULL DEFAULT '{}',variables TEXT NOT NULL DEFAULT '{}',error TEXT,rounds INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,lease_until INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,finished_at INTEGER);
      CREATE TABLE IF NOT EXISTS agent_messages(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,role TEXT NOT NULL,kind TEXT NOT NULL,content TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tool_calls(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,message_id TEXT,tool TEXT NOT NULL,input_summary TEXT NOT NULL DEFAULT '{}',output_summary TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL,product_refs TEXT NOT NULL DEFAULT '{}',error TEXT,started_at INTEGER,finished_at INTEGER);
      CREATE TABLE IF NOT EXISTS comparison_reports(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,title TEXT NOT NULL,version INTEGER NOT NULL,report TEXT NOT NULL,sample TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL,duration_ms REAL NOT NULL DEFAULT 0,UNIQUE(project_id,version));
      CREATE TABLE IF NOT EXISTS creative_briefs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,version INTEGER NOT NULL,content TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(project_id,version));
      CREATE TABLE IF NOT EXISTS outlines(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,brief_id TEXT,version INTEGER NOT NULL,content TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(project_id,version));
      CREATE TABLE IF NOT EXISTS script_versions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,brief_id TEXT,outline_id TEXT,version INTEGER NOT NULL,source TEXT NOT NULL,content TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(project_id,version));
      CREATE TABLE IF NOT EXISTS video_scripts(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,title TEXT NOT NULL,topic TEXT NOT NULL,selling_points TEXT NOT NULL DEFAULT '',tone TEXT NOT NULL DEFAULT '',target_audience TEXT NOT NULL DEFAULT '',hook_technique TEXT NOT NULL DEFAULT '',core_angle TEXT NOT NULL DEFAULT '',estimated_duration_sec INTEGER NOT NULL DEFAULT 0,scenes TEXT NOT NULL DEFAULT '[]',created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS video_scripts_video ON video_scripts(video_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS prompt_templates(id TEXT PRIMARY KEY,kind TEXT NOT NULL,name TEXT NOT NULL,text TEXT NOT NULL,current_version INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_template_versions(id TEXT PRIMARY KEY,template_id TEXT NOT NULL REFERENCES prompt_templates(id) ON DELETE CASCADE,version INTEGER NOT NULL,text TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(template_id,version));
      CREATE TABLE IF NOT EXISTS evaluation_samples(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),kind TEXT NOT NULL,window_seconds INTEGER,reference TEXT NOT NULL DEFAULT '{}',notes TEXT NOT NULL DEFAULT '',held_out INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS evaluation_reviews(id TEXT PRIMARY KEY,sample_id TEXT NOT NULL REFERENCES evaluation_samples(id) ON DELETE CASCADE,analysis_id TEXT NOT NULL,verdict TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL);
    `);
  const jobColumns = db.prepare("PRAGMA table_info(jobs)").all() as any[];
  if (!jobColumns.some((c) => c.name === "window_seconds"))
    db.exec(
      "ALTER TABLE jobs ADD COLUMN window_seconds INTEGER NOT NULL DEFAULT 3",
    );
  if (!jobColumns.some((c) => c.name === "mode"))
    db.exec("ALTER TABLE jobs ADD COLUMN mode TEXT NOT NULL DEFAULT 'hook'");
  if (!jobColumns.some((c) => c.name === "parent_job_id"))
    db.exec("ALTER TABLE jobs ADD COLUMN parent_job_id TEXT");
  if (!jobColumns.some((c) => c.name === "input_fingerprint"))
    db.exec(
      "ALTER TABLE jobs ADD COLUMN input_fingerprint TEXT NOT NULL DEFAULT ''",
    );
  db.exec("DROP INDEX IF EXISTS jobs_active_video");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS jobs_active_scope ON jobs(video_id,mode) WHERE status IN ('queued','running')",
  );
  const sourceColumns = db.prepare("PRAGMA table_info(sources)").all() as any[];
  if (!sourceColumns.some((column) => column.name === "last_sync"))
    db.exec("ALTER TABLE sources ADD COLUMN last_sync INTEGER");

  // 迁移旧库中 analyses / full_video_analyses 对 jobs(id) 的强外键，改为 ON DELETE SET NULL，
  // 确保清理历史分析任务/批次时不会报外键失败，并完整保留已生成的分析报告。
  const analysesSchema = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='analyses'")
    .get() as { sql?: string } | undefined;
  const fullAnalysesSchema = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='full_video_analyses'")
    .get() as { sql?: string } | undefined;

  const needsAnalysesMigration =
    analysesSchema?.sql && !/ON DELETE SET NULL/i.test(analysesSchema.sql);
  const needsFullMigration =
    fullAnalysesSchema?.sql &&
    !/ON DELETE SET NULL/i.test(fullAnalysesSchema.sql);

  if (needsAnalysesMigration || needsFullMigration) {
    db.exec("PRAGMA foreign_keys=OFF;");
    try {
      db.exec("BEGIN;");
      if (needsAnalysesMigration) {
        db.exec(`
          CREATE TABLE analyses_migrated(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),job_id TEXT UNIQUE REFERENCES jobs(id) ON DELETE SET NULL,version INTEGER NOT NULL,model TEXT NOT NULL,prompt_version TEXT NOT NULL,report TEXT NOT NULL,artifacts TEXT NOT NULL,usage TEXT NOT NULL,created_at INTEGER NOT NULL,duration_ms REAL NOT NULL DEFAULT 0,UNIQUE(video_id,version));
          INSERT INTO analyses_migrated SELECT id,video_id,job_id,version,model,prompt_version,report,artifacts,usage,created_at,duration_ms FROM analyses;
          DROP TABLE analyses;
          ALTER TABLE analyses_migrated RENAME TO analyses;
        `);
      }
      if (needsFullMigration) {
        db.exec(`
          CREATE TABLE full_video_analyses_migrated(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),job_id TEXT UNIQUE REFERENCES jobs(id) ON DELETE SET NULL,version INTEGER NOT NULL,model TEXT NOT NULL,prompt_version TEXT NOT NULL,report TEXT NOT NULL,artifacts TEXT NOT NULL,usage TEXT NOT NULL,transcript_version_id TEXT,created_at INTEGER NOT NULL,duration_ms REAL NOT NULL DEFAULT 0,UNIQUE(video_id,version));
          INSERT INTO full_video_analyses_migrated SELECT id,video_id,job_id,version,model,prompt_version,report,artifacts,usage,transcript_version_id,created_at,duration_ms FROM full_video_analyses;
          DROP TABLE full_video_analyses;
          ALTER TABLE full_video_analyses_migrated RENAME TO full_video_analyses;
        `);
      }
      db.exec("COMMIT;");
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {}
      throw error;
    } finally {
      db.exec("PRAGMA foreign_keys=ON;");
    }
  }
}
