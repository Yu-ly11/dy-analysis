import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Transcript } from "../../../contracts/analysis.ts";
import { projectRoot } from "../../bootstrap/paths.ts";
import { runtimePaths } from "../media/runtime.ts";
class LocalAsr {
  child: ReturnType<typeof spawn> | null = null;
  pending = new Map<
    string,
    {
      resolve: (value: any) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private start() {
    if (this.child && !this.child.killed) return;
    const child = spawn(
      runtimePaths().python,
      ["-u", path.join(projectRoot, "python/asr_worker.py")],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PYTHONUTF8: "1" },
      },
    );
    this.child = child;
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      let data: any;
      try {
        data = JSON.parse(line);
      } catch {
        return;
      }
      const pending = this.pending.get(data.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(data.id);
      data.ok
        ? pending.resolve(data.result)
        : pending.reject(new Error(data.error || "语音识别失败。"));
    });
    const fail = () => {
      if (this.child !== child) return;
      this.child = null;
      for (const [id, req] of this.pending) {
        clearTimeout(req.timer);
        req.reject(
          new Error("本地语音组件退出，请检查 Python 与模型环境后重试。"),
        );
        this.pending.delete(id);
      }
    };
    child.stderr!.on("data", () => {
      /* Drain diagnostics without leaking them into JSONL or logs. */
    });
    child.stdin!.on("error", fail);
    child.on("error", fail);
    child.on("close", fail);
  }
  request(
    audioPath: string,
    windowSeconds = 3,
    timeoutMs = 90000,
  ): Promise<{ segments: Transcript[]; elapsedMs: number; language?: string }> {
    this.start();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const requestChild = this.child;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.child === requestChild) {
          this.child = null;
          requestChild?.kill();
        }
        reject(new Error("本机语音识别超时。"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      requestChild!.stdin!.write(
        JSON.stringify({
          id,
          audioPath,
          windowSeconds,
          language: process.env.ASR_LANGUAGE || "zh",
        }) + "\n",
      );
    });
  }
  stop() {
    const child = this.child;
    this.child = null;
    child?.kill();
    for (const [id, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new Error("本地语音组件已停止，任务将在重启后恢复。"));
      this.pending.delete(id);
    }
  }
}
export const asr = new LocalAsr();
