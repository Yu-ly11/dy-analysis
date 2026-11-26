import { randomUUID } from "node:crypto";
import type {
  JsonObject,
  ModelProfile,
  PromptTemplate,
  PromptTemplateVersion,
  RoleBinding,
  ServiceConnection,
} from "../../../contracts/types.ts";
import type { StoreContext } from "./context.ts";
import { asObject, parse } from "./encoding.ts";

export class SettingsRepository {
  deletePromptTemplate(id: string) {
    this.context.db.prepare("DELETE FROM prompt_templates WHERE id=?").run(id);
    this.context.addEvent("prompt.template_deleted", { templateId: id });
  }
  deleteRoleBinding(role: string) {
    this.context.db.prepare("DELETE FROM role_bindings WHERE role=?").run(role);
  }

  readonly context: StoreContext;
  readonly dependencies: Record<string, never>;
  constructor(context: StoreContext, dependencies: Record<string, never>) {
    this.context = context;
    this.dependencies = dependencies;
  }
  serviceConnections(): ServiceConnection[] {
    const keys = asObject(this.context.getSetting("connection_keys"));
    return this.context.db
      .prepare("SELECT * FROM service_connections ORDER BY created_at")
      .all()
      .map((r: any) => ({
        id: r.id,
        name: r.name,
        baseUrl: r.base_url,
        protocol: r.protocol,
        timeoutMs: r.timeout_ms,
        hasKey: !!keys[r.id],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
  }

  getServiceConnection(id: string): ServiceConnection | null {
    const row = this.context.db
      .prepare("SELECT * FROM service_connections WHERE id=?")
      .get(id) as any;
    if (!row) return null;
    const keys = asObject(this.context.getSetting("connection_keys"));
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      protocol: row.protocol,
      timeoutMs: row.timeout_ms,
      hasKey: !!keys[row.id],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  upsertServiceConnection(input: {
    id?: string;
    name: string;
    baseUrl: string;
    timeoutMs?: number;
  }) {
    const now = Date.now();
    const id = input.id || randomUUID();
    if (input.id)
      this.context.db
        .prepare(
          "UPDATE service_connections SET name=?,base_url=?,timeout_ms=?,updated_at=? WHERE id=?",
        )
        .run(input.name, input.baseUrl, input.timeoutMs || 90000, now, id);
    else
      this.context.db
        .prepare(
          "INSERT INTO service_connections(id,name,base_url,protocol,timeout_ms,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          id,
          input.name,
          input.baseUrl,
          "openai-compatible",
          input.timeoutMs || 90000,
          now,
          now,
        );
    this.context.addEvent("settings.connection_updated", { id });
    return this.getServiceConnection(id)!;
  }

  deleteServiceConnection(id: string) {
    this.context.db
      .prepare("DELETE FROM service_connections WHERE id=?")
      .run(id);
    const keys = asObject(this.context.getSetting("connection_keys"));
    if (keys[id]) {
      delete keys[id];
      this.context.setSetting("connection_keys", keys);
    }
    this.context.db
      .prepare(
        "DELETE FROM role_bindings WHERE profile_id IN (SELECT id FROM model_profiles WHERE connection_id=?)",
      )
      .run(id);
    this.context.addEvent("settings.connection_deleted", { id });
  }

  modelProfiles(): ModelProfile[] {
    return this.context.db
      .prepare("SELECT * FROM model_profiles ORDER BY created_at")
      .all()
      .map((r: any) => ({
        id: r.id,
        connectionId: r.connection_id,
        name: r.name,
        model: r.model,
        capabilities: parse(r.capabilities, []),
        tested: parse(r.tested, []),
        params: parse(r.params),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
  }

  getModelProfile(id: string): ModelProfile | null {
    const row = this.context.db
      .prepare("SELECT * FROM model_profiles WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          connectionId: row.connection_id,
          name: row.name,
          model: row.model,
          capabilities: parse(row.capabilities, []),
          tested: parse(row.tested, []),
          params: parse(row.params),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
  }

  upsertModelProfile(input: {
    id?: string;
    connectionId: string;
    name: string;
    model: string;
    capabilities?: string[];
    params?: JsonObject;
  }) {
    const now = Date.now();
    const id = input.id || randomUUID();
    const capabilities = Array.isArray(input.capabilities)
      ? input.capabilities.filter((c): c is string => typeof c === "string")
      : ["text"];
    if (input.id) {
      const existing = this.getModelProfile(input.id);
      const resetTested =
        existing &&
        (existing.connectionId !== input.connectionId ||
          existing.model !== input.model);
      this.context.db
        .prepare(
          "UPDATE model_profiles SET connection_id=?,name=?,model=?,capabilities=?,tested=?,params=?,updated_at=? WHERE id=?",
        )
        .run(
          input.connectionId,
          input.name,
          input.model,
          JSON.stringify(capabilities),
          JSON.stringify(resetTested ? [] : existing?.tested || []),
          JSON.stringify(input.params || {}),
          now,
          id,
        );
    } else
      this.context.db
        .prepare(
          "INSERT INTO model_profiles(id,connection_id,name,model,capabilities,tested,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .run(
          id,
          input.connectionId,
          input.name,
          input.model,
          JSON.stringify(capabilities),
          JSON.stringify([]),
          JSON.stringify(input.params || {}),
          now,
          now,
        );
    this.context.addEvent("settings.model_profile_updated", { id });
    return this.getModelProfile(id)!;
  }

  markProfileTested(id: string, capability: string) {
    const profile = this.getModelProfile(id);
    if (!profile) return;
    const tested = [...new Set([...profile.tested, capability])];
    this.context.db
      .prepare("UPDATE model_profiles SET tested=? WHERE id=?")
      .run(JSON.stringify(tested), id);
    this.context.addEvent("settings.model_profile_tested", { id, capability });
  }

  deleteModelProfile(id: string) {
    this.context.db.prepare("DELETE FROM model_profiles WHERE id=?").run(id);
    this.context.db
      .prepare("DELETE FROM role_bindings WHERE profile_id=?")
      .run(id);
    this.context.addEvent("settings.model_profile_deleted", { id });
  }

  roleBindings(): RoleBinding[] {
    return this.context.db
      .prepare("SELECT * FROM role_bindings")
      .all()
      .map((r: any) => ({
        role: r.role,
        kind: r.kind,
        profileId: r.profile_id,
        config: parse(r.config),
        updatedAt: r.updated_at,
      }));
  }

  getRoleBinding(role: string): RoleBinding | null {
    const row = this.context.db
      .prepare("SELECT * FROM role_bindings WHERE role=?")
      .get(role) as any;
    return row
      ? {
          role: row.role,
          kind: row.kind,
          profileId: row.profile_id,
          config: parse(row.config),
          updatedAt: row.updated_at,
        }
      : null;
  }

  upsertRoleBinding(
    role: string,
    input: {
      kind: "local" | "api";
      profileId?: string | null;
      config?: JsonObject;
    },
  ) {
    this.context.db
      .prepare(
        "INSERT INTO role_bindings(role,kind,profile_id,config,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(role) DO UPDATE SET kind=excluded.kind,profile_id=excluded.profile_id,config=excluded.config,updated_at=excluded.updated_at",
      )
      .run(
        role,
        input.kind,
        input.profileId || null,
        JSON.stringify(input.config || {}),
        Date.now(),
      );
    this.context.addEvent("settings.role_binding_updated", { role });
  }

  templateFromRow(r: any): PromptTemplate {
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      text: r.text,
      currentVersion: r.current_version,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  listPromptTemplates(kind?: string) {
    const rows = kind
      ? this.context.db
          .prepare(
            "SELECT * FROM prompt_templates WHERE kind=? ORDER BY updated_at DESC",
          )
          .all(kind)
      : this.context.db
          .prepare("SELECT * FROM prompt_templates ORDER BY updated_at DESC")
          .all();
    return rows.map((r: any) => this.templateFromRow(r));
  }

  getPromptTemplate(id: string): PromptTemplate | null {
    const row = this.context.db
      .prepare("SELECT * FROM prompt_templates WHERE id=?")
      .get(id) as any;
    return row ? this.templateFromRow(row) : null;
  }

  createPromptTemplate(
    kind: "system" | "user",
    name: string,
    text: string,
  ): PromptTemplate {
    const now = Date.now(),
      id = randomUUID();
    this.context.db
      .prepare(
        "INSERT INTO prompt_templates(id,kind,name,text,current_version,created_at,updated_at) VALUES(?,?,?,?,1,?,?)",
      )
      .run(id, kind, name, text, now, now);
    this.context.db
      .prepare(
        "INSERT INTO prompt_template_versions(id,template_id,version,text,created_at) VALUES(?,?,1,?,?)",
      )
      .run(randomUUID(), id, text, now);
    this.context.addEvent("prompt.template_created", { templateId: id });
    return this.getPromptTemplate(id)!;
  }

  updatePromptTemplate(
    id: string,
    input: { name?: string; text?: string },
  ): PromptTemplate {
    const template = this.getPromptTemplate(id);
    if (!template)
      throw Object.assign(new Error("提示词模板不存在"), { status: 404 });
    const now = Date.now();
    if (input.text !== undefined && input.text !== template.text) {
      const version = template.currentVersion + 1;
      this.context.db
        .prepare(
          "INSERT INTO prompt_template_versions(id,template_id,version,text,created_at) VALUES(?,?,?,?,?)",
        )
        .run(randomUUID(), id, version, input.text, now);
      this.context.db
        .prepare(
          "UPDATE prompt_templates SET text=?,current_version=?,updated_at=? WHERE id=?",
        )
        .run(input.text, version, now, id);
    } else if (input.name !== undefined)
      this.context.db
        .prepare("UPDATE prompt_templates SET name=?,updated_at=? WHERE id=?")
        .run(input.name, now, id);
    this.context.addEvent("prompt.template_updated", { templateId: id });
    return this.getPromptTemplate(id)!;
  }

  templateVersions(id: string): PromptTemplateVersion[] {
    return this.context.db
      .prepare(
        "SELECT * FROM prompt_template_versions WHERE template_id=? ORDER BY version DESC",
      )
      .all(id)
      .map((r: any) => ({
        id: r.id,
        templateId: r.template_id,
        version: r.version,
        text: r.text,
        createdAt: r.created_at,
      }));
  }
}
