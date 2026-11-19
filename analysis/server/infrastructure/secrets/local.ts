import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
function secretKey(store: { dataDir: string }): Buffer {
  const filename = path.join(store.dataDir, ".settings-secret");
  if (!existsSync(filename)) {
    try {
      writeFileSync(filename, randomBytes(32), { mode: 0o600, flag: "wx" });
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const key = readFileSync(filename);
  if (key.length !== 32)
    throw new Error("本机配置加密文件损坏，请恢复数据目录备份");
  return key;
}
export function encrypt(store: { dataDir: string }, plain: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", secretKey(store), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    body: body.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}
export function decrypt(store: { dataDir: string }, envelope: any) {
  if (!envelope) return "";
  const decipher = createDecipheriv(
    "aes-256-gcm",
    secretKey(store),
    Buffer.from(envelope.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(envelope.body, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
