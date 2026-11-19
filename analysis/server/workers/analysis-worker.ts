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
async function main() {
  while (!stopping) {
    let job;
    try {
      job = store.claimNextJob(60000);
    } catch (error) {
      console.error("任务数据库暂时不可用。");
      await sleep(1500);
      continue;
    }
    if (job) {
      await execute(job);
      continue;
    }
    await sleep(600);
  }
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
