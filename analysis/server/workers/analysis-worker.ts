import { createAnalysisRuntime } from "../bootstrap/analysis-runtime.ts";
import { asr } from "../infrastructure/asr/local.ts";
import { stopMediaProcesses } from "../infrastructure/media/process.ts";
import { openDatabase } from "../infrastructure/sqlite/store.ts";
const store = openDatabase();
let stopping = false;
const shutdown = new AbortController();
function stop() {
  stopping = true;
  shutdown.abort();
  asr.stop();
  stopMediaProcesses();
}
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const { execute } = createAnalysisRuntime(
  store,
  shutdown.signal,
  () => stopping,
);
const CONCURRENCY = Math.max(
  1,
  Math.min(Number(process.env.ANALYSIS_CONCURRENCY) || 3, 5),
);
async function main() {
  const runningJobs = new Set<Promise<void>>();

  while (!stopping) {
    while (runningJobs.size < CONCURRENCY && !stopping) {
      let job;
      try {
        job = store.claimNextJob(60000);
      } catch (error) {
        console.error("任务数据库暂时不可用。");
        break;
      }
      if (!job) break;

      const task = (async () => {
        try {
          await execute(job);
        } catch (error) {
          console.error(`任务 ${job.id} 执行发生未捕获异常:`, error);
        }
      })();

      runningJobs.add(task);
      task.finally(() => runningJobs.delete(task));
    }

    if (runningJobs.size >= CONCURRENCY) {
      await Promise.race(runningJobs);
    } else {
      await sleep(600);
    }
  }

  await Promise.allSettled(runningJobs);
  asr.stop();
  store.close();
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop);
process.on("disconnect", stop);
process.on("message", (message) => {
  if (
    message &&
    typeof message === "object" &&
    "type" in message &&
    message.type === "shutdown"
  ) {
    stop();
    process.send?.({ type: "shutdown-ready" });
  }
});
main().catch(() => {
  asr.stop();
  store.close();
  process.exitCode = 1;
});
