import { randomBytes } from "node:crypto";
import type { StoragePort } from "../../../contracts/storage.ts";
import type {
  JsonObject,
  ModelConfig,
  ModelProfile,
  RoleBinding,
} from "../../../contracts/types.ts";
import { decrypt, encrypt } from "../../infrastructure/secrets/local.ts";

export function validateModelInput(input: any) {
  if (typeof input !== "object" || !input)
    throw Object.assign(new Error("模型配置格式错误"), { status: 400 });
  if (input.baseUrl !== undefined && input.baseUrl !== "") {
    let url: URL;
    try {
      url = new URL(input.baseUrl);
    } catch {
      throw Object.assign(new Error("请填写完整的 API 地址"), { status: 400 });
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      throw Object.assign(
        new Error(
          "API 地址应为 http(s) 接口基础路径，不能包含凭证、查询参数或片段",
        ),
        { status: 400 },
      );
    if (
      url.protocol === "http:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      throw Object.assign(
        new Error("远程 API 请使用 HTTPS；HTTP 仅支持本机模型服务"),
        { status: 400 },
      );
  }
  if (
    input.apiKey !== undefined &&
    (typeof input.apiKey !== "string" || input.apiKey.length > 10000)
  )
    throw Object.assign(new Error("API Key 格式错误"), { status: 400 });
  if (
    input.model !== undefined &&
    (typeof input.model !== "string" || input.model.length > 300)
  )
    throw Object.assign(new Error("模型名称格式错误"), { status: 400 });
}
export function validateConnectionInput(input: any) {
  if (typeof input !== "object" || !input)
    throw Object.assign(new Error("服务连接格式错误"), { status: 400 });
  if (
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 120
  )
    throw Object.assign(new Error("请填写服务名称"), { status: 400 });
  if (input.baseUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(input.baseUrl);
    } catch {
      throw Object.assign(new Error("请填写完整的 API 地址"), { status: 400 });
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      throw Object.assign(new Error("API 地址应为 http(s) 接口基础路径"), {
        status: 400,
      });
    if (
      url.protocol === "http:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      throw Object.assign(
        new Error("远程 API 请使用 HTTPS；HTTP 仅支持本机模型服务"),
        { status: 400 },
      );
  }
  if (
    input.apiKey !== undefined &&
    (typeof input.apiKey !== "string" || input.apiKey.length > 10000)
  )
    throw Object.assign(new Error("API Key 格式错误"), { status: 400 });
  if (
    input.timeoutMs !== undefined &&
    (!Number.isFinite(Number(input.timeoutMs)) ||
      Number(input.timeoutMs) < 10000 ||
      Number(input.timeoutMs) > 300000)
  )
    throw Object.assign(new Error("超时设置应为10–300秒"), { status: 400 });
}

// ── 旧版扁平配置（兼容路径，读取 settings.model） ───────────────────
export type GetLegacyModelConfigStore = Pick<
  StoragePort,
  "getSetting" | "dataDir"
>;
export function getLegacyModelConfig(
  store: GetLegacyModelConfigStore,
): ModelConfig {
  const stored = store.getSetting("model") || {};
  return {
    baseUrl: stored.baseUrl || "",
    model: stored.model || "",
    apiKey: decrypt(store, stored.key),
    timeoutMs: Math.max(10000, Math.min(300000, stored.timeoutMs || 90000)),
  };
}
export type PublicModelConfigStore = Pick<StoragePort, "getSetting">;
export function publicModelConfig(store: PublicModelConfigStore) {
  const stored = store.getSetting("model") || {};
  return {
    baseUrl: stored.baseUrl || "",
    model: stored.model || "",
    hasKey: !!stored.key,
    timeoutMs: stored.timeoutMs || 90000,
  };
}
export type SaveModelConfigStore = Pick<
  StoragePort,
  "getSetting" | "setSetting" | "addEvent" | "dataDir"
>;
export function saveModelConfig(store: SaveModelConfigStore, input: any) {
  validateModelInput(input);
  const stored = store.getSetting("model") || {};
  const next = {
    ...stored,
    ...(input.baseUrl !== undefined
      ? { baseUrl: String(input.baseUrl).trim().replace(/\/+$/, "") }
      : {}),
    ...(input.model !== undefined ? { model: String(input.model).trim() } : {}),
    timeoutMs: Math.max(
      10000,
      Math.min(300000, Number(input.timeoutMs ?? stored.timeoutMs) || 90000),
    ),
  };
  if (input.clearKey === true) delete next.key;
  else if (input.apiKey?.trim()) next.key = encrypt(store, input.apiKey.trim());
  store.setSetting("model", next);
  store.addEvent("settings.model_updated", {});
  return publicModelConfig(store);
}

// ── 三层配置：服务连接 / 模型配置 / 用途绑定 ─────────────────────────
export type ConnectionKeysStore = Pick<StoragePort, "getSetting">;
function connectionKeys(store: ConnectionKeysStore): Record<string, any> {
  const value = store.getSetting("connection_keys");
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}
export type UpsertServiceConnectionStore = Pick<
  StoragePort,
  | "getServiceConnection"
  | "upsertServiceConnection"
  | "setSetting"
  | "addEvent"
  | "dataDir"
  | "getSetting"
>;
export function upsertServiceConnection(
  store: UpsertServiceConnectionStore,
  input: {
    id?: string;
    name: string;
    baseUrl?: string;
    apiKey?: string;
    clearKey?: boolean;
    timeoutMs?: number;
  },
) {
  validateConnectionInput(input);
  const existing = input.id ? store.getServiceConnection(input.id) : null;
  if (existing) {
    if (input.baseUrl !== undefined && !input.baseUrl)
      throw Object.assign(new Error("API 地址不能为空"), { status: 400 });
    const saved = store.upsertServiceConnection({
      id: input.id,
      name: input.name.trim(),
      baseUrl: (input.baseUrl ?? existing.baseUrl).trim().replace(/\/+$/, ""),
      timeoutMs: input.timeoutMs ?? existing.timeoutMs,
    });
    if (input.clearKey === true) {
      const keys = connectionKeys(store);
      delete keys[saved.id];
      store.setSetting("connection_keys", keys);
    } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      const keys = connectionKeys(store);
      keys[saved.id] = encrypt(store, input.apiKey.trim());
      store.setSetting("connection_keys", keys);
    }
    store.addEvent("settings.connection_updated", { id: saved.id });
    return store.getServiceConnection(saved.id)!;
  }
  if (!input.baseUrl)
    throw Object.assign(new Error("请填写 API 地址"), { status: 400 });
  const saved = store.upsertServiceConnection({
    name: input.name.trim(),
    baseUrl: input.baseUrl.trim().replace(/\/+$/, ""),
    timeoutMs: input.timeoutMs || 90000,
  });
  if (input.apiKey?.trim()) {
    const keys = connectionKeys(store);
    keys[saved.id] = encrypt(store, input.apiKey.trim());
    store.setSetting("connection_keys", keys);
  }
  return store.getServiceConnection(saved.id)!;
}
export type ConnectionApiKeyStore = Pick<StoragePort, "dataDir" | "getSetting">;
export function connectionApiKey(
  store: ConnectionApiKeyStore,
  connectionId: string,
): string {
  const keys = connectionKeys(store);
  return decrypt(store, keys[connectionId]);
}
export type DeleteServiceConnectionStore = Pick<
  StoragePort,
  "getServiceConnection" | "deleteServiceConnection"
>;
export function deleteServiceConnection(
  store: DeleteServiceConnectionStore,
  id: string,
) {
  const connection = store.getServiceConnection(id);
  if (!connection)
    throw Object.assign(new Error("服务连接不存在"), { status: 404 });
  store.deleteServiceConnection(id);
  return { ok: true };
}
export function validateProfileInput(input: any) {
  if (typeof input !== "object" || !input)
    throw Object.assign(new Error("模型配置格式错误"), { status: 400 });
  if (
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 120
  )
    throw Object.assign(new Error("请填写配置名称"), { status: 400 });
  if (
    typeof input.model !== "string" ||
    !input.model.trim() ||
    input.model.length > 300
  )
    throw Object.assign(new Error("请填写模型名称"), { status: 400 });
  if (typeof input.connectionId !== "string" || !input.connectionId)
    throw Object.assign(new Error("请选择服务连接"), { status: 400 });
  if (
    input.capabilities !== undefined &&
    (!Array.isArray(input.capabilities) ||
      input.capabilities.some(
        (c: any) => !["vision", "asr", "agent", "text"].includes(c),
      ))
  )
    throw Object.assign(new Error("用途能力格式错误"), { status: 400 });
}
export type UpsertModelProfileStore = Pick<
  StoragePort,
  "getServiceConnection" | "upsertModelProfile"
>;
export function upsertModelProfile(
  store: UpsertModelProfileStore,
  input: {
    id?: string;
    connectionId: string;
    name: string;
    model: string;
    capabilities?: string[];
    params?: JsonObject;
  },
) {
  validateProfileInput(input);
  if (!store.getServiceConnection(input.connectionId))
    throw Object.assign(new Error("服务连接不存在"), { status: 404 });
  return store.upsertModelProfile({
    id: input.id,
    connectionId: input.connectionId,
    name: input.name.trim(),
    model: input.model.trim(),
    capabilities: input.capabilities,
    params: input.params,
  });
}
export type DeleteModelProfileStore = Pick<
  StoragePort,
  "getModelProfile" | "deleteModelProfile"
>;
export function deleteModelProfile(store: DeleteModelProfileStore, id: string) {
  if (!store.getModelProfile(id))
    throw Object.assign(new Error("模型配置不存在"), { status: 404 });
  store.deleteModelProfile(id);
  return { ok: true };
}
const ROLES = ["asr", "vision", "agent", "text"] as const;
export type UpsertRoleBindingStore = Pick<
  StoragePort,
  "getModelProfile" | "upsertRoleBinding" | "getRoleBinding"
>;
export function upsertRoleBinding(
  store: UpsertRoleBindingStore,
  role: string,
  input: {
    kind: "local" | "api";
    profileId?: string | null;
    config?: JsonObject;
  },
) {
  if (!ROLES.includes(role as any))
    throw Object.assign(new Error("用途类型无效"), { status: 400 });
  if (input.kind === "local" && role !== "asr")
    throw Object.assign(new Error("只有语音识别支持本机引擎"), { status: 400 });
  if (input.kind === "api") {
    if (!input.profileId)
      throw Object.assign(new Error("API 识别需要选择模型配置"), {
        status: 400,
      });
    if (!store.getModelProfile(input.profileId))
      throw Object.assign(new Error("模型配置不存在"), { status: 404 });
  }
  store.upsertRoleBinding(role, {
    kind: input.kind,
    profileId: input.profileId ?? null,
    config: input.config,
  });
  return store.getRoleBinding(role)!;
}
export type DeleteRoleBindingStore = Pick<StoragePort, "deleteRoleBinding">;
export function deleteRoleBinding(store: DeleteRoleBindingStore, role: string) {
  store.deleteRoleBinding(role);
}

export interface ResolvedRoleConfig {
  kind: "local" | "api";
  profile: ModelProfile | null;
  connection: {
    id: string;
    name: string;
    baseUrl: string;
    timeoutMs: number;
  } | null;
  config: ModelConfig;
}
/** 按用途绑定解析实际调用配置；未绑定时回退旧版扁平配置（vision）或报错（其他用途）。 */
export type ResolveRoleConfigStore = Pick<
  StoragePort,
  | "getRoleBinding"
  | "getModelProfile"
  | "getServiceConnection"
  | "getSetting"
  | "dataDir"
>;
export function resolveRoleConfig(
  store: ResolveRoleConfigStore,
  role: string,
): ResolvedRoleConfig {
  const binding: RoleBinding | null = store.getRoleBinding(role);
  if (binding?.kind === "api" && binding.profileId) {
    const profile = store.getModelProfile(binding.profileId);
    const connection = profile
      ? store.getServiceConnection(profile.connectionId)
      : null;
    if (profile && connection)
      return {
        kind: "api",
        profile,
        connection: {
          id: connection.id,
          name: connection.name,
          baseUrl: connection.baseUrl,
          timeoutMs: connection.timeoutMs,
        },
        config: {
          baseUrl: connection.baseUrl,
          model: profile.model,
          apiKey: connectionApiKey(store, connection.id),
          timeoutMs: connection.timeoutMs,
        },
      };
  }
  if (binding?.kind === "local")
    return {
      kind: "local",
      profile: null,
      connection: null,
      config: { baseUrl: "", model: "", apiKey: "", timeoutMs: 90000 },
    };
  const legacy = getLegacyModelConfig(store);
  if (legacy.baseUrl && legacy.model)
    return { kind: "api", profile: null, connection: null, config: legacy };
  throw Object.assign(
    new Error(
      role === "vision"
        ? "请先在设置中保存模型 API 地址和模型名称，再开始分析"
        : "请先在设置中为对应用途配置模型",
    ),
    { status: 409 },
  );
}
/** 兼容旧调用点：图文分析用途。 */
export type GetModelConfigStore = Pick<
  StoragePort,
  | "getRoleBinding"
  | "getModelProfile"
  | "getServiceConnection"
  | "getSetting"
  | "dataDir"
>;
export function getModelConfig(store: GetModelConfigStore): ModelConfig {
  return resolveRoleConfig(store, "vision").config;
}

export type GetPairingTokenStore = Pick<
  StoragePort,
  "getSetting" | "setSetting"
>;
export function getPairingToken(store: GetPairingTokenStore): string {
  let token = store.getSetting("pairing-token");
  if (!token) {
    token = randomBytes(24).toString("hex");
    store.setSetting("pairing-token", token);
  }
  return token;
}
export type RotatePairingTokenStore = Pick<
  StoragePort,
  "setSetting" | "addEvent"
>;
export function rotatePairingToken(store: RotatePairingTokenStore) {
  const token = randomBytes(24).toString("hex");
  store.setSetting("pairing-token", token);
  store.addEvent("settings.connection_rotated", {});
  return token;
}
