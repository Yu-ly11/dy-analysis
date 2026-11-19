import { executeAgentRun } from "../bootstrap/agent-runtime.ts";
import { openDatabase } from "../infrastructure/sqlite/store.ts";

const store = openDatabase();
let stopping = false;
const shutdown = new AbortController();
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
function stop() {
  stopping = true;
  shutdown.abort();
}

async function main() {
  while (!stopping) {
    let run;
    try {
      run = store.claimNextRun(120000);
    } catch {
      await sleep(1500);
      continue;
    }
    if (run) {
      await executeAgentRun(store, run.id, shutdown.signal, sleep);
      continue;
    }
    await sleep(600);
  }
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
  store.close();
  process.exitCode = 1;
});
