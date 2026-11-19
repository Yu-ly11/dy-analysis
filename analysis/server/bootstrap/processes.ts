import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "./paths.ts";
export function createProcessSupervisor(
  dataDir: string,
  enabled: boolean,
  redact: (text: string) => string,
) {
  let worker: ChildProcess | null = null,
    agentWorker: ChildProcess | null = null,
    closing = false,
    restartTimer: ReturnType<typeof setTimeout> | null = null,
    agentRestartTimer: ReturnType<typeof setTimeout> | null = null;
  let workerStartedAt: number | null = null,
    workerExit: string | null = null;
  let agentWorkerStartedAt: number | null = null,
    agentWorkerExit: string | null = null;
  function startWorker() {
    if (closing || !enabled) return;
    const entry = path.join(projectRoot, "server", "worker.ts");
    if (!existsSync(entry)) {
      workerExit = "任务执行组件不存在";
      return;
    }
    worker = spawn(process.execPath, [entry], {
      cwd: projectRoot,
      env: { ...process.env, ANALYSIS_DATA_DIR: dataDir },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
    });
    workerStartedAt = Date.now();
    worker.on("error", (error) => {
      workerExit = redact(error.message);
    });
    worker.on("exit", (code, signal) => {
      workerExit = `exit=${code}; signal=${signal || ""}`;
      worker = null;
      if (!closing) restartTimer = setTimeout(startWorker, 3000);
    });
  }
  function startAgentWorker() {
    if (closing || !enabled) return;
    const entry = path.join(projectRoot, "server", "agent-worker.ts");
    if (!existsSync(entry)) {
      agentWorkerExit = "Agent 执行组件不存在";
      return;
    }
    agentWorker = spawn(process.execPath, [entry], {
      cwd: projectRoot,
      env: { ...process.env, ANALYSIS_DATA_DIR: dataDir },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
    });
    agentWorkerStartedAt = Date.now();
    agentWorker.on("error", (error) => {
      agentWorkerExit = redact(error.message);
    });
    agentWorker.on("exit", (code, signal) => {
      agentWorkerExit = `exit=${code}; signal=${signal || ""}`;
      agentWorker = null;
      if (!closing) agentRestartTimer = setTimeout(startAgentWorker, 3000);
    });
  }
  async function close() {
    closing = true;
    if (restartTimer) clearTimeout(restartTimer);
    if (agentRestartTimer) clearTimeout(agentRestartTimer);
    for (const active of [worker, agentWorker]) {
      if (!active || active.exitCode !== null) continue;
      // Windows kill terminates Node without running JS signal handlers. Ask the
      // child to stop ASR/FFmpeg and cancel in-flight network work before killing it.
      await new Promise<void>((resolve) => {
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          active.off("message", onMessage);
          resolve();
        };
        const onMessage = (message: any) => {
          if (message?.type === "shutdown-ready") done();
        };
        const timer = setTimeout(done, 1500);
        active.on("message", onMessage);
        active.once("exit", done);
        try {
          if (active.connected)
            active.send({ type: "shutdown" }, (error) => {
              if (error) done();
            });
          else done();
        } catch {
          done();
        }
      });
      if (active.exitCode === null) {
        const exited = new Promise<void>((resolve) => {
          active.once("exit", () => resolve());
          setTimeout(resolve, 1500).unref();
        });
        active.kill();
        await exited;
      }
    }
  }
  const health = () => ({
    worker: {
      enabled,
      running: !!worker && worker.exitCode === null,
      startedAt: workerStartedAt,
      lastExit: workerExit,
    },
    agentWorker: {
      enabled,
      running: !!agentWorker && agentWorker.exitCode === null,
      startedAt: agentWorkerStartedAt,
      lastExit: agentWorkerExit,
    },
  });
  return { startWorker, startAgentWorker, close, health };
}
